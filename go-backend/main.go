// ĐKHP Web Application - Go Backend Server
// High-concurrency course registration tool
//
// Thay thế Node.js Express bằng Go + Gin để tận dụng:
// - Goroutines thay vì Single-Thread Event Loop
// - Connection Pooling tối ưu với net/http
// - sync.Map cho trạng thái in-memory thread-safe
// - Một HTTP server trên PORT (mặc định 3000)
package main

import (
	"context"
	"dkhp-backend/config"
	"dkhp-backend/handlers"
	"dkhp-backend/services"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/gin-gonic/gin"
)

func main() {
	gin.SetMode(gin.ReleaseMode)

	port := config.DefaultPort
	if portEnv := strings.TrimSpace(os.Getenv("PORT")); portEnv != "" {
		configured, err := strconv.Atoi(portEnv)
		if err != nil || configured < 1 || configured > 65535 {
			log.Fatalf("PORT không hợp lệ: %s (cần số từ 1 đến 65535)", portEnv)
		}
		port = configured
	}
	runSingleServer(port)
}

// setupRouter cấu hình Gin router với tất cả các route
func setupRouter() *gin.Engine {
	r := gin.New()
	r.Use(gin.Recovery())

	// Logger tùy chỉnh
	r.Use(gin.LoggerWithFormatter(func(param gin.LogFormatterParams) string {
		return fmt.Sprintf("[%s] %s %s %d %s\n",
			param.TimeStamp.Format("15:04:05"),
			param.Method,
			param.Path,
			param.StatusCode,
			param.Latency,
		)
	}))

	// Timing middleware có cấu trúc (mặc định tắt, bật bằng ENABLE_TIMING_LOG=1)
	r.Use(services.TimingMiddleware())

	// CORS middleware
	r.Use(func(c *gin.Context) {
		origin := c.GetHeader("Origin")
		if origin == "" {
			origin = "*"
		}
		c.Header("Access-Control-Allow-Origin", origin)
		c.Header("Access-Control-Allow-Credentials", "true")
		c.Header("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS")
		c.Header("Access-Control-Allow-Headers", "Content-Type, Authorization")

		if c.Request.Method == "OPTIONS" {
			c.AbortWithStatus(204)
			return
		}
		c.Next()
	})

	// ===== Static Files =====
	// Phục vụ thư mục /public từ thư mục cha (nơi chứa Node.js project)
	publicDir := findPublicDir()
	staticCache := func(c *gin.Context) {
		c.Header("Cache-Control", "public, max-age=3600")
		c.Next()
	}
	r.Group("/css", staticCache).Static("/", filepath.Join(publicDir, "css"))
	r.Group("/js", staticCache).Static("/", filepath.Join(publicDir, "js"))
	r.Group("/images", staticCache).Static("/", filepath.Join(publicDir, "images"))

	// ===== API Routes =====

	// Auth routes (/api/user/*)
	userGroup := r.Group("/api/user")
	{
		userGroup.POST("/login", handlers.PostLogin)
		userGroup.GET("/getSummaryProfile", handlers.GetSummaryProfile)
		userGroup.GET("/validate", handlers.GetValidate)
		userGroup.POST("/logout", handlers.PostLogout)
		userGroup.GET("/me", handlers.GetCurrentUser)
	}

	// Events routes (/api/events/*)
	eventsGroup := r.Group("/api/events")
	{
		eventsGroup.POST("/auto/start", handlers.PostAutoEventStart)
		eventsGroup.POST("/auto/stop", handlers.PostAutoEventStop)
		eventsGroup.GET("/auto/status", handlers.GetAutoEventStatus)
		eventsGroup.GET("/view-logs", handlers.GetEventViewLogs)
		eventsGroup.POST("/view-logs/clear", handlers.PostEventViewLogsClear)
		eventsGroup.POST("/view-logs/stop/:sessionId", handlers.PostEventViewLogsStop)
	}

	// Registration routes (/api/registration/*)
	regGroup := r.Group("/api/registration")
	{
		regGroup.POST("/main", handlers.PostRegisterMain)
		regGroup.POST("/extra", handlers.PostRegisterExtra)
		regGroup.POST("/improvement", handlers.PostRegisterImprovement)
		regGroup.DELETE("/cancel/:idDangKy", handlers.DeleteCancelRegistration)
		regGroup.POST("/auto/start", handlers.PostAutoStart)
		regGroup.GET("/auto/status", handlers.GetAutoStatus)
		regGroup.POST("/auto/stop", handlers.PostAutoStop)
		regGroup.GET("/view-logs", handlers.GetViewLogs)
		regGroup.POST("/view-logs/clear", handlers.PostViewLogsClear)
		regGroup.POST("/view-logs/stop/:sessionId", handlers.PostViewLogsStop)
	}

	// Gateway route (obfuscated proxy)
	r.POST("/api/gateway", handlers.GatewayHandler)

	// Proxy routes (/api/dkhp/*, /api/dkhpdk/*, /api/eventWeb/*, /api/notification/*)
	r.Any("/api/dkhp/*path", handlers.ProxyHandler)
	r.Any("/api/dkhpdk/*path", handlers.ProxyHandler)
	r.Any("/api/eventWeb/*path", handlers.ProxyHandler)
	r.Any("/api/notification/*path", handlers.ProxyHandler)

	// ===== Redirect routes =====
	r.GET("/event", func(c *gin.Context) {
		c.Redirect(http.StatusFound, "/api/events/view-logs")
	})
	r.GET("/logs", func(c *gin.Context) {
		c.Redirect(http.StatusFound, "/api/registration/view-logs")
	})
	r.GET("/dkhp-logs", func(c *gin.Context) {
		c.Redirect(http.StatusFound, "/api/registration/view-logs")
	})

	// SPA fallback: serve index.html for all other routes
	r.NoRoute(func(c *gin.Context) {
		if c.Request.URL.Path == "/admin.html" || c.Request.URL.Path == "/api/keys" || strings.HasPrefix(c.Request.URL.Path, "/api/keys/") {
			c.Status(http.StatusNotFound)
			return
		}
		c.File(filepath.Join(publicDir, "index.html"))
	})

	return r
}

// findPublicDir tìm thư mục public (hỗ trợ cả dev và build)
func findPublicDir() string {
	// Ưu tiên 1: thư mục public cùng cấp với go-backend
	parentPublic := filepath.Join("..", "public")
	if info, err := os.Stat(parentPublic); err == nil && info.IsDir() {
		abs, _ := filepath.Abs(parentPublic)
		return abs
	}

	// Ưu tiên 2: thư mục public cùng thư mục với executable
	exePath, _ := os.Executable()
	exeDir := filepath.Dir(exePath)
	exePublic := filepath.Join(exeDir, "public")
	if info, err := os.Stat(exePublic); err == nil && info.IsDir() {
		return exePublic
	}

	// Ưu tiên 3: thư mục public tuyệt đối
	cwd, _ := os.Getwd()
	cwdPublic := filepath.Join(cwd, "public")
	if info, err := os.Stat(cwdPublic); err == nil && info.IsDir() {
		return cwdPublic
	}

	// Fallback: parent dir
	log.Println("⚠️ Không tìm thấy thư mục /public. Sử dụng fallback:", parentPublic)
	abs, _ := filepath.Abs(parentPublic)
	return abs
}

// runSingleServer chạy 1 server trên port chỉ định
func runSingleServer(port int) {
	router := setupRouter()
	addr := fmt.Sprintf("0.0.0.0:%d", port)

	srv := &http.Server{
		Addr:              addr,
		Handler:           router,
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       120 * time.Second,
	}

	// Graceful shutdown
	go func() {
		quit := make(chan os.Signal, 1)
		signal.Notify(quit, syscall.SIGINT, syscall.SIGTERM)
		<-quit
		log.Println("🛑 Shutting down server...")
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		if err := srv.Shutdown(ctx); err != nil {
			log.Fatal("Server forced to shutdown:", err)
		}
	}()

	if config.TurnstileConfigured() {
		log.Printf("🔐 Turnstile provider: %s (đã cấu hình key)", config.TurnstileProvider())
	} else {
		log.Printf("⚠️ Turnstile provider: %s (chưa cấu hình key)", config.TurnstileProvider())
	}
	log.Printf("✅ ĐKHP Tool - một cổng: http://localhost:%d", port)
	if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
		log.Fatalf("❌ Lỗi khởi động server port %d: %v", port, err)
	}
}
