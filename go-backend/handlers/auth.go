// Package handlers - Auth Handler
// Xử lý đăng nhập, đăng xuất, kiểm tra token
package handlers

import (
	"context"
	"dkhp-backend/config"
	"dkhp-backend/models"
	"errors"
	"log"
	"net/http"

	"github.com/gin-gonic/gin"

	"dkhp-backend/services"
)

// PostLogin xử lý đăng nhập tài khoản sinh viên qua Portal
// POST /api/user/login
func PostLogin(c *gin.Context) {
	var body struct {
		Username string `json:"username"`
		Password string `json:"password"`
	}
	if err := c.ShouldBindJSON(&body); err != nil || body.Username == "" || body.Password == "" {
		c.JSON(http.StatusBadRequest, gin.H{
			"success": false,
			"message": "Vui lòng nhập tên đăng nhập và mật khẩu",
		})
		return
	}

	log.Printf("[Auth] Đang gửi đăng nhập cho MSSV: %s", body.Username)

	resp, err := services.RequestPortal(c.Request.Context(), services.DefaultClient, http.MethodPost, "/user/login",
		&models.Credentials{Username: body.Username, Password: body.Password}, "")
	if err != nil {
		if errors.Is(err, services.ErrTurnstileSolve) || errors.Is(err, services.ErrTurnstileKeyMissing) {
			log.Printf("[Auth] Giải Turnstile thất bại: %v", err)
			c.JSON(http.StatusServiceUnavailable, gin.H{
				"success":       false,
				"isServerError": true,
				"message":       "Không giải được Turnstile. Kiểm tra PEAK_API_KEY/SOLVERCF_CLIENT_KEY và số dư nhà cung cấp rồi thử lại.",
				"detail":        err.Error(),
			})
			return
		}
		sendPortalConnectionError(c, err, false)
		return
	}
	if resp.StatusCode == http.StatusForbidden && !config.TurnstileConfigured() {
		c.JSON(http.StatusForbidden, gin.H{
			"success": false,
			"message": "Portal yêu cầu Turnstile token. Server chưa cấu hình PEAK_API_KEY hoặc SOLVERCF_CLIENT_KEY.",
		})
		return
	}
	if resp.Temporary() {
		status := resp.StatusCode
		if status < 400 {
			status = http.StatusBadGateway
		}
		c.JSON(status, gin.H{"success": false, "isServerError": true, "statusCode": status,
			"message": "Portal đang quá tải hoặc chưa trả phản hồi hợp lệ. Hãy thử lại sau ít giây."})
		return
	}
	if !resp.Success() {
		c.JSON(resp.StatusCode, resp.Data)
		return
	}
	token, _ := resp.Data["token"].(string)
	if token == "" {
		c.JSON(http.StatusBadGateway, gin.H{"success": false, "isServerError": true, "message": "Portal chưa cấp token. Vui lòng thử lại."})
		return
	}

	// Return the token immediately. A slow optional profile request must not lose a successful login.
	c.JSON(http.StatusOK, gin.H{
		"success":     true,
		"message":     "Đăng nhập thành công",
		"token":       token,
		"studentInfo": gin.H{"maSinhVien": body.Username},
	})
}

// GetSummaryProfile proxy lấy thông tin sinh viên
// GET /api/user/getSummaryProfile
func GetSummaryProfile(c *gin.Context) {
	token := extractToken(c)
	if token == "" {
		c.JSON(http.StatusUnauthorized, gin.H{"success": false, "message": "Unauthorized"})
		return
	}

	result, err := services.DoUpstream(
		c.Request.Context(),
		services.DefaultClient,
		config.RequestTimeout,
		services.DefaultRetryConfig(),
		func(attemptCtx context.Context) (*http.Request, error) {
			req, err := http.NewRequestWithContext(attemptCtx, http.MethodGet, config.PortalBaseURL+"/user/getSummaryProfile", nil)
			if err != nil {
				return nil, err
			}
			setPortalHeaders(req, token)
			return req, nil
		},
	)
	if err != nil {
		sendPortalConnectionError(c, err, false)
		return
	}

	c.Data(result.StatusCode, "application/json; charset=utf-8", result.Body)
}

// PostLogout xử lý đăng xuất
// POST /api/user/logout
func PostLogout(c *gin.Context) {
	c.JSON(http.StatusOK, gin.H{
		"success": true,
		"message": "Đăng xuất thành công",
	})
}

// GetValidate kiểm tra session/token còn hiệu lực không
// GET /api/user/validate
func GetValidate(c *gin.Context) {
	token := extractToken(c)
	if token == "" {
		c.JSON(http.StatusOK, gin.H{"success": false, "message": "Chưa đăng nhập"})
		return
	}

	result, err := services.DoUpstream(
		c.Request.Context(),
		services.DefaultClient,
		config.RequestTimeout,
		services.DefaultRetryConfig(),
		func(attemptCtx context.Context) (*http.Request, error) {
			req, err := http.NewRequestWithContext(attemptCtx, http.MethodGet, config.PortalBaseURL+"/dkhp/getHocPhanHocMoi?idDot=0", nil)
			if err != nil {
				return nil, err
			}
			setPortalHeaders(req, token)
			return req, nil
		},
	)
	if err != nil {
		c.JSON(http.StatusOK, gin.H{"success": false, "message": "Không thể kiểm tra token"})
		return
	}

	if result.StatusCode == http.StatusUnauthorized {
		c.JSON(http.StatusOK, gin.H{"success": false, "message": "Token đã hết hạn"})
		return
	}

	if result.StatusCode == http.StatusOK {
		c.JSON(http.StatusOK, gin.H{"success": true, "message": "Token hợp lệ"})
		return
	}

	c.JSON(http.StatusOK, gin.H{"success": false, "message": "Không thể kiểm tra token"})
}

// GetCurrentUser trả về thông tin user hiện tại (client-side token)
// GET /api/user/me
func GetCurrentUser(c *gin.Context) {
	c.JSON(http.StatusOK, gin.H{
		"success": false,
		"message": "Chưa đăng nhập",
	})
}

// ========== Helper ==========

// extractToken lấy Bearer token từ header Authorization
func extractToken(c *gin.Context) string {
	auth := c.GetHeader("Authorization")
	if len(auth) > 7 && auth[:7] == "Bearer " {
		return auth[7:]
	}
	return ""
}

// setPortalHeaders thiết lập các header chuẩn cho request proxy đến Portal
func setPortalHeaders(req *http.Request, token string) {
	req.Header.Set("User-Agent", config.UserAgent)
	req.Header.Set("Accept", "application/json, text/plain, */*")
	req.Header.Set("Accept-Language", "vi-VN,vi;q=0.9,en-US;q=0.8,en;q=0.7")
	req.Header.Set("Origin", config.PortalOrigin)
	req.Header.Set("Referer", config.PortalOrigin+"/")
	req.Header.Set("Content-Type", "application/json")
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
}
