package videoparser

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestParserBlocksPrivateAndMetadataURLs(t *testing.T) {
	t.Setenv("CANVAS_ALLOW_PRIVATE_UPSTREAMS", "false")
	t.Setenv("CANVAS_ALLOWED_PRIVATE_UPSTREAM_HOSTS", "")

	parser := NewParser("/nonexistent/chromium", 5*time.Second)
	blocked := []string{
		"http://127.0.0.1:8080",
		"http://169.254.169.254/latest/meta-data/",
		"http://10.0.0.1",
		"file:///etc/passwd",
		"http://localhost:3000/video.mp4",
		"http://192.168.1.1/stream.mp4",
		"http://172.16.0.5/internal",
		"http://[::1]:8080/video.mp4",
		"ftp://example.com/video.mp4",
		"http://user:pass@example.com/video.mp4",
	}

	for _, raw := range blocked {
		t.Run(raw, func(t *testing.T) {
			if _, err := ValidateEntryURL(raw); err == nil {
				t.Fatalf("ValidateEntryURL(%q) unexpectedly succeeded", raw)
			}
			_, err := parser.ParseAndDownload(context.Background(), raw, 1<<20)
			if err == nil {
				t.Fatalf("ParseAndDownload(%q) unexpectedly succeeded", raw)
			}
			if AsError(err).Code != ErrBlocked {
				t.Fatalf("ParseAndDownload(%q) code = %s, want %s (err=%v)", raw, AsError(err).Code, ErrBlocked, err)
			}
		})
	}
}

func TestLocalOutboundProxyBlocksInternalSubrequest(t *testing.T) {
	t.Setenv("CANVAS_ALLOW_PRIVATE_UPSTREAMS", "false")
	t.Setenv("CANVAS_ALLOWED_PRIVATE_UPSTREAM_HOSTS", "")

	var hits atomic.Int64
	secret := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("secret"))
	}))
	defer secret.Close()

	// 即使环境中配置了指向本机的 HTTP_PROXY，代理层也必须先阻断本机与私网目标，防止 configuredProxyHost 绕过。
	t.Setenv("HTTP_PROXY", secret.URL)
	t.Setenv("http_proxy", secret.URL)

	proxy, err := StartLocalOutboundProxy()
	if err != nil {
		t.Fatalf("StartLocalOutboundProxy: %v", err)
	}
	defer proxy.Close()

	proxyURL, err := url.Parse(proxy.URL())
	if err != nil {
		t.Fatalf("parse proxy URL: %v", err)
	}
	host, _, err := net.SplitHostPort(proxyURL.Host)
	if err != nil || host != "127.0.0.1" {
		t.Fatalf("proxy must bind 127.0.0.1 only, got %q", proxy.URL())
	}

	// 1. 直接 HTTP 正向代理请求
	directTargets := []string{
		secret.URL + "/internal",
		"http://127.0.0.1/health",
		"http://10.0.0.1/admin",
		"http://169.254.169.254/latest/meta-data/",
		"http://192.168.1.10/",
		"http://localhost/status",
		"http://example.com:8443/",
	}
	for _, target := range directTargets {
		conn, err := net.DialTimeout("tcp", proxyURL.Host, 3*time.Second)
		if err != nil {
			t.Fatalf("dial proxy: %v", err)
		}
		_, _ = fmt.Fprintf(conn, "GET %s HTTP/1.1\r\nHost: blocked\r\nConnection: close\r\n\r\n", target)
		resp, err := http.ReadResponse(bufio.NewReader(conn), nil)
		_ = conn.Close()
		if err != nil {
			t.Fatalf("direct proxy read %s: %v", target, err)
		}
		_ = resp.Body.Close()
		if resp.StatusCode != http.StatusForbidden {
			t.Fatalf("direct proxy %s status = %d, want 403", target, resp.StatusCode)
		}
	}

	// 2. HTTPS CONNECT 隧道请求
	connectTargets := []string{
		strings.TrimPrefix(secret.URL, "http://"),
		"127.0.0.1:443",
		"10.0.0.1:443",
		"169.254.169.254:443",
		"192.168.1.1:443",
		"localhost:443",
		"example.com:8443",
	}
	for _, target := range connectTargets {
		conn, err := net.DialTimeout("tcp", proxyURL.Host, 3*time.Second)
		if err != nil {
			t.Fatalf("dial proxy: %v", err)
		}
		_, _ = fmt.Fprintf(conn, "CONNECT %s HTTP/1.1\r\nHost: %s\r\n\r\n", target, target)
		line, err := bufio.NewReader(conn).ReadString('\n')
		_ = conn.Close()
		if err != nil {
			t.Fatalf("CONNECT %s read: %v", target, err)
		}
		if !strings.Contains(line, "403") {
			t.Fatalf("CONNECT %s response = %q, want HTTP 403", target, strings.TrimSpace(line))
		}
	}

	if hits.Load() != 0 {
		t.Fatalf("secret loopback server was reached %d times through local proxy", hits.Load())
	}
}

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(req *http.Request) (*http.Response, error) {
	return f(req)
}

func TestParserRedirectToPrivateBlocked(t *testing.T) {
	t.Setenv("CANVAS_ALLOW_PRIVATE_UPSTREAMS", "false")
	t.Setenv("CANVAS_ALLOWED_PRIVATE_UPSTREAM_HOSTS", "")

	var secretHits atomic.Int64
	secret := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		secretHits.Add(1)
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("secret-data"))
	}))
	defer secret.Close()

	redirectTargets := []string{
		secret.URL + "/secret",
		"http://10.0.0.1/secret",
		"http://169.254.169.254/latest/meta-data/",
		"file:///etc/passwd",
	}

	for _, location := range redirectTargets {
		t.Run(location, func(t *testing.T) {
			parser := NewParser("/nonexistent/chromium", 5*time.Second)
			parser.resolveHost = func(_ context.Context, host string) ([]string, error) {
				if host == "public.example.test" {
					return []string{"93.184.216.34"}, nil
				}
				return nil, fmt.Errorf("%w: unexpected lookup %s", errEgressBlocked, host)
			}
			parser.httpClient = func(timeout time.Duration, _ string) *http.Client {
				return &http.Client{
					Timeout: timeout,
					Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
						if req.URL.Hostname() == "public.example.test" {
							resp := &http.Response{
								StatusCode: http.StatusFound,
								Header:     make(http.Header),
								Body:       http.NoBody,
								Request:    req,
							}
							resp.Header.Set("Location", location)
							return resp, nil
						}
						t.Fatalf("redirect target was requested bypassing CheckRedirect: %s", req.URL.String())
						return nil, errors.New("unreachable")
					}),
				}
			}

			_, err := parser.ParseAndDownload(context.Background(), "http://public.example.test/video", 1<<20)
			if err == nil {
				t.Fatalf("expected redirect to %s to be blocked", location)
			}
			if AsError(err).Code != ErrBlocked {
				t.Fatalf("redirect to %s code = %s, want %s (err=%v)", location, AsError(err).Code, ErrBlocked, err)
			}
		})
	}

	// 验证超过 5 跳的重定向被拒绝。
	t.Run("too-many-redirects", func(t *testing.T) {
		parser := NewParser("/nonexistent/chromium", 5*time.Second)
		parser.resolveHost = func(_ context.Context, host string) ([]string, error) {
			if host == "public.example.test" {
				return []string{"93.184.216.34"}, nil
			}
			return nil, errEgressBlocked
		}
		var hop atomic.Int32
		parser.httpClient = func(timeout time.Duration, _ string) *http.Client {
			return &http.Client{
				Timeout: timeout,
				Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
					n := hop.Add(1)
					resp := &http.Response{
						StatusCode: http.StatusFound,
						Header:     make(http.Header),
						Body:       http.NoBody,
						Request:    req,
					}
					resp.Header.Set("Location", fmt.Sprintf("http://public.example.test/hop/%d", n))
					return resp, nil
				}),
			}
		}
		_, err := parser.ParseAndDownload(context.Background(), "http://public.example.test/hop/0", 1<<20)
		if err == nil || AsError(err).Code != ErrBlocked {
			t.Fatalf("expected >5 redirects to be blocked, got: %v", err)
		}
		if hop.Load() > maxRedirectHops {
			t.Fatalf("expected at most %d hops before block, got %d", maxRedirectHops, hop.Load())
		}
	})

	if secretHits.Load() != 0 {
		t.Fatalf("secret loopback server was reached %d times via redirect", secretHits.Load())
	}
}

func TestParserChromiumUnavailableSentinel(t *testing.T) {
	parser := NewParser("/nonexistent/caelum-chromium-missing", 5*time.Second)
	_, err := parser.ParseAndDownload(context.Background(), "https://www.douyin.com/video/7400000000000000001", 1<<20)
	if !errors.Is(err, ErrChromiumUnavailable) {
		t.Fatalf("got err = %v, want ErrChromiumUnavailable", err)
	}
}

func TestChromiumArgsSecurityFlags(t *testing.T) {
	args := chromiumArgs("/tmp/caelum-chromium-test-uuid", "http://127.0.0.1:12345")
	joined := strings.Join(args, "\n")
	required := []string{
		"--headless=new",
		"--disable-gpu",
		"--no-sandbox",
		"--disable-dev-shm-usage",
		"--user-data-dir=/tmp/caelum-chromium-test-uuid",
		"--proxy-server=http://127.0.0.1:12345",
		"--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
	}
	for _, flag := range required {
		if !strings.Contains(joined, flag) {
			t.Fatalf("missing required Chromium flag %q in args: %v", flag, args)
		}
	}
	if strings.Contains(strings.ToLower(joined), "meiye") {
		t.Fatalf("legacy brand string found in Chromium args: %v", args)
	}
}
