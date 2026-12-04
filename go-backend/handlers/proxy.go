// Package handlers - Proxy Handler
// Proxy chuyển tiếp request đến Portal trường (dkhp, dkhpdk, eventWeb, gateway)
package handlers

import (
	"bytes"
	"context"
	"dkhp-backend/config"
	"encoding/base64"
	"encoding/json"
	"io"
	"log"
	"net/http"
	"strings"
	"time"

	"github.com/gin-gonic/gin"

	"dkhp-backend/services"
)

// ProxyHandler chuyển tiếp generic request tới Portal
// Dùng cho: /api/dkhp/*, /api/dkhpdk/*, /api/eventWeb/*
func ProxyHandler(c *gin.Context) {
	// Construct path: /api/dkhp/... → /dkhp/...
	originalPath := c.Request.URL.Path
	path := strings.Replace(originalPath, "/api", "", 1)
	if c.Request.URL.RawQuery != "" {
		path = path + "?" + c.Request.URL.RawQuery
	}
	targetURL := config.PortalBaseURL + path
	method := c.Request.Method

	// Token from header
	token := extractToken(c)

	headers := map[string]string{
		"User-Agent":      config.UserAgent,
		"Accept":          "application/json, text/plain, */*",
		"Accept-Language": "vi-VN,vi;q=0.9,en-US;q=0.8,en;q=0.7",
		"Origin":          config.PortalOrigin,
		"Referer":         config.PortalOrigin + "/",
	}
	if token != "" {
		headers["Authorization"] = "Bearer " + token
	}

	log.Printf("Proxying %s %s", method, targetURL)

	// Read request body
	var bodyBytes []byte
	if c.Request.Body != nil {
		var readErr error
		bodyBytes, readErr = io.ReadAll(c.Request.Body)
		if readErr != nil {
			c.JSON(http.StatusBadRequest, gin.H{"success": false, "message": "Lỗi đọc request body"})
			return
		}
	}

	result, err := services.DoUpstream(
		c.Request.Context(),
		services.DefaultClient,
		config.RequestTimeout,
		services.DefaultRetryConfig(),
		func(attemptCtx context.Context) (*http.Request, error) {
			var bodyReader io.Reader
			if len(bodyBytes) > 0 {
				bodyReader = bytes.NewReader(bodyBytes)
			}
			req, err := http.NewRequestWithContext(attemptCtx, method, targetURL, bodyReader)
			if err != nil {
				return nil, err
			}
			for k, v := range headers {
				req.Header.Set(k, v)
			}
			if method == "POST" || method == "PUT" {
				req.Header.Set("Content-Type", "application/json")
			}
			return req, nil
		},
	)
	if err != nil {
		sendPortalConnectionError(c, err, false)
		return
	}
	if retryAfter := result.Header.Get("Retry-After"); retryAfter != "" {
		c.Header("Retry-After", retryAfter)
	}
	c.Data(result.StatusCode, "application/json; charset=utf-8", result.Body)
}

// GatewayHandler xử lý endpoint /api/gateway (obfuscated proxy)
// Frontend gửi payload mã hóa base64, server giải mã rồi proxy, sau đó mã hóa response trả về
// POST /api/gateway
func GatewayHandler(c *gin.Context) {
	tracker := services.TimingFromContext(c.Request.Context())
	jsonStart := time.Now()
	var body map[string]interface{}
	if err := c.ShouldBindJSON(&body); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"success": false, "message": "Invalid gateway payload"})
		return
	}

	// Decode base64 payload nếu có field "p"
	if p, ok := body["p"].(string); ok && p != "" {
		decoded, err := base64.StdEncoding.DecodeString(p)
		if err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"success": false, "message": "Invalid gateway payload"})
			return
		}
		if err := json.Unmarshal(decoded, &body); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"success": false, "message": "Invalid gateway payload"})
			return
		}
	}
	tracker.AddJSON(time.Since(jsonStart))

	method, _ := body["method"].(string)
	if method == "" {
		method = "GET"
	}
	endpoint, _ := body["endpoint"].(string)
	if endpoint == "" {
		c.JSON(http.StatusBadRequest, gin.H{"success": false, "message": "Missing endpoint"})
		return
	}
	data := body["data"]
	payloadToken, _ := body["token"].(string)

	// Token priority: payload → header
	effectiveToken := payloadToken
	if effectiveToken == "" {
		effectiveToken = extractToken(c)
	}

	headers := map[string]string{
		"User-Agent":      config.UserAgent,
		"Accept":          "application/json, text/plain, */*",
		"Accept-Language": "vi-VN,vi;q=0.9,en-US;q=0.8,en;q=0.7",
		"Origin":          config.PortalOrigin,
		"Referer":         config.PortalOrigin + "/",
	}
	if effectiveToken != "" {
		headers["Authorization"] = "Bearer " + effectiveToken
	}

	if !strings.HasPrefix(endpoint, "/") {
		endpoint = "/" + endpoint
	}
	targetURL := config.PortalBaseURL + endpoint

	var dataBytes []byte
	if data != nil {
		marshalStart := time.Now()
		var err error
		dataBytes, err = json.Marshal(data)
		tracker.AddJSON(time.Since(marshalStart))
		if err != nil {
			sendGatewayError(c, http.StatusBadRequest, "Invalid gateway data")
			return
		}
	}

	result, err := services.DoUpstream(
		c.Request.Context(),
		services.DefaultClient,
		config.RequestTimeout,
		services.DefaultRetryConfig(),
		func(attemptCtx context.Context) (*http.Request, error) {
			var bodyReader io.Reader
			if len(dataBytes) > 0 {
				bodyReader = bytes.NewReader(dataBytes)
			}
			req, err := http.NewRequestWithContext(attemptCtx, method, targetURL, bodyReader)
			if err != nil {
				return nil, err
			}
			for k, v := range headers {
				req.Header.Set(k, v)
			}
			if method == "POST" || method == "PUT" {
				req.Header.Set("Content-Type", "application/json")
			}
			return req, nil
		},
	)
	if err != nil {
		sendPortalConnectionError(c, err, true)
		return
	}
	if retryAfter := result.Header.Get("Retry-After"); retryAfter != "" {
		c.Header("Retry-After", retryAfter)
	}

	// Encode response as base64
	encodeStart := time.Now()
	encoded := base64.StdEncoding.EncodeToString(result.Body)
	tracker.AddJSON(time.Since(encodeStart))
	c.JSON(result.StatusCode, gin.H{"r": encoded})
}

// sendGatewayError gửi lỗi dạng gateway (base64-encoded)
func sendGatewayError(c *gin.Context, status int, message string) {
	errObj, _ := json.Marshal(map[string]interface{}{"success": false, "message": message})
	encoded := base64.StdEncoding.EncodeToString(errObj)
	c.JSON(status, gin.H{"r": encoded})
}
