package videoparser

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"yingce/backend/internal/outbound"
)

const (
	// DefaultParserTimeout 是单次解析与下载的硬超时（与 CE-040 契约一致）。
	DefaultParserTimeout = 30 * time.Second
	// DefaultMaxDownloadBytes 是流式下载单文件体积上限（500MB）。
	DefaultMaxDownloadBytes int64 = 500 << 20
)

// ErrChromiumUnavailable 在宿主机未安装或无法执行 Chromium 时返回，上层据此引导用户改用本地上传。
var ErrChromiumUnavailable = errors.New("服务器未安装 Chromium，请改用本地上传")

// ParseResult 是 CE-040 统一的视频解析与下载结果。
type ParseResult struct {
	Platform    string `json:"platform"`
	Title       string `json:"title"`
	VideoURL    string `json:"videoUrl"`
	CoverURL    string `json:"coverUrl"`
	DurationSec int    `json:"durationSec"`
	LocalPath   string `json:"-"` // 经 outbound 安全下载后的临时文件
}

// Parser 封装双层 SSRF 防护（入口 URL/跳转校验 + 本地受控 outbound 正向代理）与 Chromium 进程组硬超时清理。
type Parser struct {
	chromiumBin string
	timeout     time.Duration
	// 仅包内测试可覆盖以下钩子以验证 302 重定向二次校验等场景，生产保持 nil 强制走 internal/outbound。
	httpClient  func(timeout time.Duration, proxy string) *http.Client
	resolveHost func(ctx context.Context, host string) ([]string, error)
}

// NewParser 创建视频解析器；timeout <= 0 时默认使用 30s 硬超时。
func NewParser(chromiumBin string, timeout time.Duration) *Parser {
	if timeout <= 0 {
		timeout = DefaultParserTimeout
	}
	return &Parser{
		chromiumBin: strings.TrimSpace(chromiumBin),
		timeout:     timeout,
	}
}

func parseAndCheckEntryShape(rawURL string) (*url.URL, error) {
	trimmed := strings.TrimSpace(rawURL)
	if trimmed == "" {
		return nil, newError(ErrInvalidLink, "链接不能为空", nil)
	}
	if len(trimmed) > maxLinkLength {
		return nil, newError(ErrInvalidLink, "链接过长", nil)
	}
	parsed, err := url.Parse(trimmed)
	if err != nil {
		return nil, newError(ErrInvalidLink, "链接格式无效", err)
	}
	scheme := strings.ToLower(parsed.Scheme)
	if scheme != "http" && scheme != "https" {
		return nil, newError(ErrBlocked, "仅支持 http / https 链接", fmt.Errorf("%w: scheme %q", errEgressBlocked, parsed.Scheme))
	}
	if parsed.Hostname() == "" {
		return nil, newError(ErrInvalidLink, "链接格式无效", nil)
	}
	if parsed.User != nil {
		return nil, newError(ErrBlocked, "链接不允许包含认证信息", errEgressBlocked)
	}
	return parsed, nil
}

// ValidateEntryURL 执行第一层 SSRF 入口校验：仅放行无认证信息的 http/https 公网地址，
// 拒绝 localhost、环回、RFC1918 私网、链路本地、云元数据 169.254.169.254 与其他保留地址。
func ValidateEntryURL(rawURL string) (*url.URL, error) {
	parsed, err := parseAndCheckEntryShape(rawURL)
	if err != nil {
		return nil, err
	}
	host := normalizeHost(parsed.Hostname())
	if isBlockedSSRFHost(host) {
		return nil, newError(ErrBlocked, "不允许访问本机或内网地址", fmt.Errorf("%w: host %q", errEgressBlocked, host))
	}
	if ip := net.ParseIP(host); ip != nil && isBlockedSSRFIP(ip) {
		return nil, newError(ErrBlocked, "不允许访问本机、内网或链路本地地址", fmt.Errorf("%w: ip %s", errEgressBlocked, ip.String()))
	}
	if _, err := outbound.ValidateOutboundURL(parsed.String()); err != nil {
		return nil, newError(ErrBlocked, "链接指向的地址不允许访问", fmt.Errorf("%w: %v", errEgressBlocked, err))
	}
	return parsed, nil
}

func (p *Parser) validateURLWithPolicy(ctx context.Context, rawURL string) (*url.URL, error) {
	parsed, err := parseAndCheckEntryShape(rawURL)
	if err != nil {
		return nil, err
	}
	host := normalizeHost(parsed.Hostname())
	if isBlockedSSRFHost(host) {
		return nil, newError(ErrBlocked, "不允许访问本机或内网地址", fmt.Errorf("%w: host %q", errEgressBlocked, host))
	}
	if ip := net.ParseIP(host); ip != nil && isBlockedSSRFIP(ip) {
		return nil, newError(ErrBlocked, "不允许访问本机、内网或链路本地地址", fmt.Errorf("%w: ip %s", errEgressBlocked, ip.String()))
	}
	if p.resolveHost != nil {
		ips, err := p.resolveHost(ctx, host)
		if err != nil {
			return nil, newError(ErrBlocked, "链接指向的地址不允许访问", fmt.Errorf("%w: %v", errEgressBlocked, err))
		}
		if len(ips) == 0 {
			return nil, newError(ErrBlocked, "目标域名没有可用地址", errEgressBlocked)
		}
		return parsed, nil
	}
	if _, err := outbound.ValidateOutboundURL(parsed.String()); err != nil {
		return nil, newError(ErrBlocked, "链接指向的地址不允许访问", fmt.Errorf("%w: %v", errEgressBlocked, err))
	}
	return parsed, nil
}

func (p *Parser) resolveChromiumBin() (string, error) {
	if p.chromiumBin != "" {
		if path, err := exec.LookPath(p.chromiumBin); err == nil {
			return path, nil
		}
		return "", ErrChromiumUnavailable
	}
	if path := findChromium(); path != "" {
		return path, nil
	}
	return "", ErrChromiumUnavailable
}

func (p *Parser) newSafeHTTPClient(timeout time.Duration) *http.Client {
	var base *http.Client
	if p.httpClient != nil {
		base = p.httpClient(timeout, "")
	} else {
		base = outbound.OutboundHTTPClient(timeout)
	}
	client := *base
	inner := base.CheckRedirect
	client.Jar = nil
	client.CheckRedirect = func(req *http.Request, via []*http.Request) error {
		if len(via) >= maxRedirectHops {
			return newError(ErrBlocked, "链接跳转次数过多", errEgressBlocked)
		}
		if _, err := p.validateURLWithPolicy(req.Context(), req.URL.String()); err != nil {
			return err
		}
		req.Header.Del("Cookie")
		if p.httpClient == nil && inner != nil {
			return inner(req, via)
		}
		return nil
	}
	return &client
}

// ParseAndDownload 按双层 SSRF 防护解析视频链接并流式下载到临时文件，强制限制体积上限（默认/最大 500MB）。
func (p *Parser) ParseAndDownload(ctx context.Context, rawURL string, maxBytes int64) (*ParseResult, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	ctx, cancel := context.WithTimeout(ctx, p.timeout)
	defer cancel()

	// 第一层：入口协议与 IP/域名校验（即使无 Chromium 也必须先行拦截内网/元数据/file://）。
	parsed, err := p.validateURLWithPolicy(ctx, rawURL)
	if err != nil {
		return nil, err
	}

	if maxBytes <= 0 || maxBytes > DefaultMaxDownloadBytes {
		maxBytes = DefaultMaxDownloadBytes
	}

	chromiumBin, chromiumErr := p.resolveChromiumBin()

	svcOpts := Options{
		ChromiumPath:    chromiumBin,
		NoBrowser:       chromiumErr != nil,
		PageTimeout:     p.timeout,
		ProviderTimeout: p.timeout,
		DownloadTimeout: p.timeout,
		MaxBytes:        maxBytes,
		HTTPClient:      p.httpClient,
		ResolveHost:     p.resolveHost,
	}
	svc := New(svcOpts, nil)
	defer svc.Close()

	// 命中受支持的平台时走多平台适配器解析（内部启动绑定 internal/outbound 的本地正向代理）。
	if link, idErr := svc.Identify(parsed.String()); idErr == nil {
		if link.Platform.Info().Key == PlatformDouyin && chromiumErr != nil {
			return nil, ErrChromiumUnavailable
		}
		result, parseErr := svc.Parse(ctx, link, nil)
		if parseErr != nil {
			if errors.Is(parseErr, ErrChromiumUnavailable) {
				return nil, ErrChromiumUnavailable
			}
			return nil, parseErr
		}
		tmpDir, err := os.MkdirTemp("", "caelum-video-dl-*")
		if err != nil {
			return nil, err
		}
		downloaded, dlErr := svc.DownloadWithin(ctx, result, tmpDir, nil, maxBytes)
		if dlErr != nil {
			_ = os.RemoveAll(tmpDir)
			return nil, dlErr
		}
		videoURL := ""
		if _, video, _ := pickMediaWithin(result.Media, maxBytes, result.Meta.DurationMs); video != nil {
			videoURL = video.URL
		}
		return &ParseResult{
			Platform:    result.Meta.Platform,
			Title:       result.Meta.Title,
			VideoURL:    videoURL,
			CoverURL:    result.Meta.CoverURL,
			DurationSec: int(result.Meta.DurationMs / 1000),
			LocalPath:   downloaded.Path,
		}, nil
	}

	// 非平台直链路径：仍强制经过带 5 跳重定向二次校验的 outbound 客户端与 io.LimitReader 限体积下载。
	return p.downloadDirectVideo(ctx, parsed, maxBytes, chromiumErr)
}

func (p *Parser) downloadDirectVideo(ctx context.Context, parsed *url.URL, maxBytes int64, chromiumErr error) (*ParseResult, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, parsed.String(), nil)
	if err != nil {
		return nil, newError(ErrInvalidLink, "链接格式无效", err)
	}
	outbound.ApplyDefaultOutboundHeaders(req)
	req.Header.Set("Accept", "*/*")

	client := p.newSafeHTTPClient(p.timeout)
	resp, err := client.Do(req)
	if err != nil {
		return nil, classifyTransportError(err, "获取视频链接失败")
	}
	defer resp.Body.Close()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, newError(ErrUpstream, fmt.Sprintf("视频链接返回状态码 %d", resp.StatusCode), nil)
	}
	contentType := strings.ToLower(resp.Header.Get("Content-Type"))
	if strings.HasPrefix(contentType, "text/") || strings.Contains(contentType, "json") || strings.Contains(contentType, "xml") {
		if chromiumErr != nil {
			return nil, chromiumErr
		}
		return nil, newError(ErrUnsupported, "暂不支持解析该页面链接，请改用本地上传", nil)
	}
	if resp.ContentLength > maxBytes {
		return nil, newError(ErrTooLarge, fmt.Sprintf("视频超过 %d MB，请裁剪后本地上传", maxBytes>>20), nil)
	}

	tmpDir, err := os.MkdirTemp("", "caelum-video-dl-*")
	if err != nil {
		return nil, err
	}
	localPath := filepath.Join(tmpDir, "reference.mp4")
	file, err := os.OpenFile(localPath, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o600)
	if err != nil {
		_ = os.RemoveAll(tmpDir)
		return nil, err
	}
	written, copyErr := io.Copy(file, io.LimitReader(resp.Body, maxBytes+1))
	closeErr := file.Close()
	if copyErr != nil {
		_ = os.RemoveAll(tmpDir)
		return nil, classifyTransportError(copyErr, "下载视频中断")
	}
	if closeErr != nil {
		_ = os.RemoveAll(tmpDir)
		return nil, closeErr
	}
	if written > maxBytes {
		_ = os.RemoveAll(tmpDir)
		return nil, newError(ErrTooLarge, fmt.Sprintf("视频超过 %d MB，请裁剪后本地上传", maxBytes>>20), nil)
	}
	if written == 0 {
		_ = os.RemoveAll(tmpDir)
		return nil, newError(ErrMedia, "视频文件为空", nil)
	}
	if container := sniffContainer(localPath); container == "" || container == "html" {
		_ = os.RemoveAll(tmpDir)
		return nil, newError(ErrMedia, "链接返回的不是有效视频文件", nil)
	}

	return &ParseResult{
		Platform:  "direct",
		Title:     filepath.Base(resp.Request.URL.Path),
		VideoURL:  resp.Request.URL.String(),
		LocalPath: localPath,
	}, nil
}
