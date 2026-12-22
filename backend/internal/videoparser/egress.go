package videoparser

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"strings"
	"sync"
	"time"

	"yingce/backend/internal/outbound"
)

// errEgressBlocked 标识被 SSRF 出口策略主动阻断的请求，代理层据此返回 403 Forbidden。
var errEgressBlocked = errors.New("egress target blocked by SSRF policy")

var blockedExtraPrefixes = []netip.Prefix{
	netip.MustParsePrefix("0.0.0.0/8"),
	netip.MustParsePrefix("100.64.0.0/10"),
	netip.MustParsePrefix("192.0.0.0/24"),
	netip.MustParsePrefix("192.0.2.0/24"),
	netip.MustParsePrefix("198.18.0.0/15"),
	netip.MustParsePrefix("198.51.100.0/24"),
	netip.MustParsePrefix("203.0.113.0/24"),
	netip.MustParsePrefix("240.0.0.0/4"),
	netip.MustParsePrefix("100::/64"),
	netip.MustParsePrefix("2001:db8::/32"),
}

// egressProxy 是只监听 127.0.0.1:0 的 HTTP / CONNECT 本地正向代理，供 Chromium 与 yt-dlp 子进程使用。
// 每个目标主机均经过 internal/outbound 校验与安全 DialContext（阻断本机、RFC1918 私网、链路本地与
// 169.254.169.254 元数据地址，以及 DNS 重绑定），默认仅放行 80 / 443 端口。
type egressProxy struct {
	listener  net.Listener
	server    *http.Server
	url       string
	closeOnce sync.Once
}

// LocalProxy 是可独立生命周期管理的本地受控出站代理封装。
type LocalProxy = egressProxy

func (p *egressProxy) URL() string {
	if p == nil {
		return ""
	}
	return p.url
}

func (p *egressProxy) Close() {
	if p == nil {
		return
	}
	p.closeOnce.Do(func() {
		_ = p.server.Close()
		_ = p.listener.Close()
	})
}

func (s *Service) egressURL() (string, error) {
	s.egressMu.Lock()
	defer s.egressMu.Unlock()
	if s.egress != nil {
		return s.egress.url, nil
	}
	proxy, err := startEgressProxy(s.opts.ResolveHost, s.opts.egressPortAllowed)
	if err != nil {
		return "", err
	}
	s.egress = proxy
	return proxy.url, nil
}

// Close 停止本地出口代理（测试与进程退出时使用）。
func (s *Service) Close() {
	s.egressMu.Lock()
	defer s.egressMu.Unlock()
	if s.egress != nil {
		s.egress.Close()
		s.egress = nil
	}
}

// StartLocalOutboundProxy 启动一个绑定 127.0.0.1:0 的本地正向代理，
// 上游拨号强制绑定 internal/outbound 安全策略，用于隔离浏览器 JS/fetch/重定向子请求。
func StartLocalOutboundProxy() (*LocalProxy, error) {
	return startEgressProxy(nil, defaultEgressPort)
}

// defaultEgressPort 只放行 80 / 443；测试可替换为放行本地测试服务器的端口。
func defaultEgressPort(port string) bool { return port == "443" || port == "80" }

func normalizeHost(host string) string {
	return strings.TrimSuffix(strings.ToLower(strings.TrimSpace(host)), ".")
}

func isBlockedSSRFHost(host string) bool {
	host = normalizeHost(host)
	return host == "" || host == "localhost" || strings.HasSuffix(host, ".localhost")
}

func isBlockedSSRFIP(ip net.IP) bool {
	if ip == nil || ip.IsLoopback() || ip.IsPrivate() || ip.IsLinkLocalMulticast() || ip.IsLinkLocalUnicast() || ip.IsUnspecified() || ip.IsMulticast() {
		return true
	}
	addr, ok := netip.AddrFromSlice(ip)
	if !ok {
		return true
	}
	addr = addr.Unmap()
	for _, prefix := range blockedExtraPrefixes {
		if prefix.Contains(addr) {
			return true
		}
	}
	return false
}

// resolveOutboundAddresses 解析主机并强制校验所有解析结果均为公网 IP，防止内网与 DNS 重绑定。
func resolveOutboundAddresses(ctx context.Context, host string) ([]string, error) {
	host = normalizeHost(host)
	if isBlockedSSRFHost(host) {
		return nil, fmt.Errorf("%w: host %q is forbidden", errEgressBlocked, host)
	}
	if ip := net.ParseIP(host); ip != nil {
		if isBlockedSSRFIP(ip) {
			return nil, fmt.Errorf("%w: ip %s is forbidden", errEgressBlocked, ip.String())
		}
		if err := outbound.ValidateOutboundHost(host); err != nil {
			return nil, fmt.Errorf("%w: %v", errEgressBlocked, err)
		}
		return []string{ip.String()}, nil
	}
	addresses, err := net.DefaultResolver.LookupIP(ctx, "ip", host)
	if err != nil {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		return nil, err
	}
	if len(addresses) == 0 {
		return nil, errors.New("no address resolved for host")
	}
	out := make([]string, 0, len(addresses))
	for _, ip := range addresses {
		if isBlockedSSRFIP(ip) {
			return nil, fmt.Errorf("%w: resolved private or metadata address", errEgressBlocked)
		}
		out = append(out, ip.String())
	}
	return out, nil
}

func outboundSafeDialContext() func(ctx context.Context, network, address string) (net.Conn, error) {
	client := outbound.OutboundHTTPClient(15 * time.Second)
	if tr, ok := client.Transport.(*http.Transport); ok && tr != nil && tr.DialContext != nil {
		return tr.DialContext
	}
	dialer := &net.Dialer{Timeout: 15 * time.Second, KeepAlive: 30 * time.Second}
	return dialer.DialContext
}

func isSSRFBlockError(err error) bool {
	if err == nil {
		return false
	}
	if errors.Is(err, errEgressBlocked) {
		return true
	}
	var badReq *outbound.BadRequestError
	if errors.As(err, &badReq) {
		return true
	}
	lower := strings.ToLower(err.Error())
	return strings.Contains(lower, "blocked") ||
		strings.Contains(lower, "不允许访问") ||
		strings.Contains(lower, "private") ||
		strings.Contains(lower, "loopback") ||
		strings.Contains(lower, "forbidden")
}

func startEgressProxy(resolve func(ctx context.Context, host string) ([]string, error), allowPort func(string) bool) (*egressProxy, error) {
	if allowPort == nil {
		allowPort = defaultEgressPort
	}
	useDefaultOutbound := resolve == nil
	baseDial := outboundSafeDialContext()

	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return nil, err
	}
	dial := func(ctx context.Context, address string) (net.Conn, error) {
		host, port, err := net.SplitHostPort(address)
		if err != nil {
			return nil, fmt.Errorf("%w: invalid address", errEgressBlocked)
		}
		if !allowPort(port) {
			return nil, fmt.Errorf("%w: egress port %s not allowed", errEgressBlocked, port)
		}
		if useDefaultOutbound {
			// 在委托 internal/outbound.DialContext 前先阻断 localhost 与字面私网/元数据 IP，
			// 避免部署环境变量 HTTP_PROXY 触发 configuredProxyHost 分支绕过本机校验。
			norm := normalizeHost(host)
			if isBlockedSSRFHost(norm) {
				return nil, fmt.Errorf("%w: host %q is forbidden", errEgressBlocked, norm)
			}
			if ip := net.ParseIP(norm); ip != nil && isBlockedSSRFIP(ip) {
				return nil, fmt.Errorf("%w: ip %s is forbidden", errEgressBlocked, ip.String())
			}
			conn, dialErr := baseDial(ctx, "tcp", address)
			if dialErr != nil {
				if isSSRFBlockError(dialErr) {
					return nil, fmt.Errorf("%w: %v", errEgressBlocked, dialErr)
				}
				return nil, dialErr
			}
			return conn, nil
		}
		ips, err := resolve(ctx, host)
		if err != nil {
			return nil, err
		}
		dialer := &net.Dialer{Timeout: 15 * time.Second, KeepAlive: 30 * time.Second}
		var lastErr error
		for _, ip := range ips {
			conn, err := dialer.DialContext(ctx, "tcp", net.JoinHostPort(ip, port))
			if err == nil {
				return conn, nil
			}
			lastErr = err
		}
		if lastErr == nil {
			lastErr = fmt.Errorf("%w: no allowed address", errEgressBlocked)
		}
		return nil, lastErr
	}
	transport := &http.Transport{
		Proxy:                 nil,
		DialContext:           func(ctx context.Context, _, address string) (net.Conn, error) { return dial(ctx, address) },
		MaxIdleConns:          16,
		IdleConnTimeout:       30 * time.Second,
		TLSHandshakeTimeout:   15 * time.Second,
		ResponseHeaderTimeout: 30 * time.Second,
	}
	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodConnect {
			serveConnect(w, r, dial)
			return
		}
		if r.URL.Scheme != "http" || r.URL.Host == "" {
			http.Error(w, "proxy only", http.StatusBadRequest)
			return
		}
		outReq := r.Clone(r.Context())
		outReq.RequestURI = ""
		for _, name := range []string{"Proxy-Authorization", "Proxy-Connection", "Connection", "Keep-Alive", "Te", "Trailer", "Upgrade"} {
			outReq.Header.Del(name)
		}
		resp, err := transport.RoundTrip(outReq)
		if err != nil {
			if isSSRFBlockError(err) {
				http.Error(w, "egress blocked by SSRF policy", http.StatusForbidden)
				return
			}
			http.Error(w, "egress blocked or unreachable", http.StatusBadGateway)
			return
		}
		defer resp.Body.Close()
		for name, values := range resp.Header {
			for _, value := range values {
				w.Header().Add(name, value)
			}
		}
		w.WriteHeader(resp.StatusCode)
		_, _ = io.Copy(w, resp.Body)
	})
	server := &http.Server{Handler: handler, ReadHeaderTimeout: 10 * time.Second}
	go func() { _ = server.Serve(listener) }()
	return &egressProxy{listener: listener, server: server, url: "http://" + listener.Addr().String()}, nil
}

func serveConnect(w http.ResponseWriter, r *http.Request, dial func(context.Context, string) (net.Conn, error)) {
	address := r.Host
	if !strings.Contains(address, ":") {
		address += ":443"
	}
	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	upstream, err := dial(ctx, address)
	cancel()
	if err != nil {
		if isSSRFBlockError(err) {
			http.Error(w, "egress blocked by SSRF policy", http.StatusForbidden)
			return
		}
		http.Error(w, "egress blocked or unreachable", http.StatusBadGateway)
		return
	}
	hijacker, ok := w.(http.Hijacker)
	if !ok {
		_ = upstream.Close()
		http.Error(w, "hijack unsupported", http.StatusInternalServerError)
		return
	}
	client, buffered, err := hijacker.Hijack()
	if err != nil {
		_ = upstream.Close()
		return
	}
	_, _ = client.Write([]byte("HTTP/1.1 200 Connection Established\r\n\r\n"))
	// 解析请求都很短；整条隧道最长 5 分钟，避免异常连接长期占用。
	deadline := time.Now().Add(5 * time.Minute)
	_ = client.SetDeadline(deadline)
	_ = upstream.SetDeadline(deadline)
	var once sync.Once
	closeBoth := func() { once.Do(func() { _ = client.Close(); _ = upstream.Close() }) }
	go func() {
		if buffered != nil && buffered.Reader.Buffered() > 0 {
			_, _ = io.CopyN(upstream, buffered, int64(buffered.Reader.Buffered()))
		}
		_, _ = io.Copy(upstream, client)
		closeBoth()
	}()
	_, _ = io.Copy(client, upstream)
	closeBoth()
}
