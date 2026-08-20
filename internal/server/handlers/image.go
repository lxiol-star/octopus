package handlers

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/bestruirui/octopus/internal/client"
	"github.com/bestruirui/octopus/internal/server/middleware"
	"github.com/bestruirui/octopus/internal/server/resp"
	"github.com/bestruirui/octopus/internal/server/router"
	"github.com/charmbracelet/log"
	"github.com/gin-gonic/gin"
)

const (
	imageProxyMaxBytes   = 32 << 20 // 单张图片允许中转的最大字节数
	imageProxyTimeout    = 30 * time.Second
	imageProxySniffBytes = 512 // http.DetectContentType 需要的前缀长度
	imageProxyUserAgent  = "Mozilla/5.0 (compatible; Octopus/1.0; +https://github.com/bestruirui/octopus)"
)

func init() {
	router.NewGroupRouter("/api/v1/image").
		Use(middleware.Auth()).
		AddRoute(
			router.NewRoute("", http.MethodGet).
				Handle(proxyImage),
		)
}

// proxyImage 由服务端拉取日志正文里引用的远端图片再回传给面板，
// 浏览器因此无需直连上游图床，也能查看受跨域、区域或鉴权限制的图片。
func proxyImage(c *gin.Context) {
	target := c.Query("url")
	if target == "" {
		resp.Error(c, http.StatusBadRequest, "image url is required")
		return
	}
	targetURL, err := url.Parse(target)
	if err != nil {
		resp.Error(c, http.StatusBadRequest, "image url is invalid")
		return
	}
	if targetURL.Scheme != "http" && targetURL.Scheme != "https" {
		resp.Error(c, http.StatusBadRequest, "image url scheme must be http or https")
		return
	}
	if targetURL.Host == "" {
		resp.Error(c, http.StatusBadRequest, "image url must have a host")
		return
	}

	useProxy, _ := strconv.ParseBool(c.Query("proxy"))
	httpClient, err := client.GetHTTPClientSystemProxy(useProxy)
	if err != nil {
		// 面板要求走代理但代理不可用时退回直连，让请求仍有机会成功。
		log.Debugf("image proxy falls back to direct connection: %v", err)
		httpClient, err = client.GetHTTPClientSystemProxy(false)
		if err != nil {
			resp.Error(c, http.StatusInternalServerError, resp.ErrInternalServer)
			return
		}
	}

	ctx, cancel := context.WithTimeout(c.Request.Context(), imageProxyTimeout)
	defer cancel()

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, targetURL.String(), nil)
	if err != nil {
		resp.Error(c, http.StatusBadRequest, "image url is invalid")
		return
	}
	req.Header.Set("Accept", "image/*,*/*;q=0.8")
	req.Header.Set("User-Agent", imageProxyUserAgent)

	upstream, err := httpClient.Do(req)
	if err != nil {
		log.Debugf("image proxy fetch failed: url=%s err=%v", targetURL.Redacted(), err)
		resp.Error(c, http.StatusBadGateway, "failed to fetch image")
		return
	}
	defer upstream.Body.Close()

	if upstream.StatusCode < http.StatusOK || upstream.StatusCode >= http.StatusMultipleChoices {
		resp.Error(c, http.StatusBadGateway, fmt.Sprintf("image host responded %d", upstream.StatusCode))
		return
	}
	if upstream.ContentLength > imageProxyMaxBytes {
		resp.Error(c, http.StatusRequestEntityTooLarge, "image is too large to preview")
		return
	}

	head := make([]byte, imageProxySniffBytes)
	read, err := io.ReadFull(upstream.Body, head)
	if err != nil && err != io.EOF && err != io.ErrUnexpectedEOF {
		resp.Error(c, http.StatusBadGateway, "failed to read image")
		return
	}
	head = head[:read]

	contentType := upstream.Header.Get("Content-Type")
	if !strings.HasPrefix(strings.ToLower(contentType), "image/") {
		contentType = http.DetectContentType(head)
		if !strings.HasPrefix(contentType, "image/") {
			resp.Error(c, http.StatusUnsupportedMediaType, "target is not an image")
			return
		}
	}

	contentLength := upstream.ContentLength
	if contentLength < 0 {
		contentLength = -1
	}
	body := io.LimitReader(io.MultiReader(bytes.NewReader(head), upstream.Body), imageProxyMaxBytes)
	c.DataFromReader(http.StatusOK, contentLength, contentType, body, map[string]string{
		"Cache-Control":           "private, max-age=3600",
		"X-Content-Type-Options":  "nosniff",
		"Content-Security-Policy": "default-src 'none'; sandbox",
	})
}
