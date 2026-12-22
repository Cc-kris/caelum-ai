package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"strings"

	"yingce/backend/internal/database"
	"yingce/backend/internal/service"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

const marketingDevicePathPrefix = "/api/marketing/device/"

// applyMarketingDeviceCORS 仅处理 /api/marketing/device/* 的浏览器扩展跨域请求。
// 该路径使用设备 Bearer Token 鉴权，严禁输出 Access-Control-Allow-Credentials，
// 且绝不放行 chrome-extension:// 或 moz-extension:// 访问主站 Cookie 路径。
func applyMarketingDeviceCORS(c *gin.Context, policy corsPolicy) bool {
	if c == nil || c.Request == nil || c.Request.URL == nil {
		return false
	}
	if !strings.HasPrefix(c.Request.URL.Path, marketingDevicePathPrefix) {
		return false
	}
	origin := strings.TrimSpace(c.GetHeader("Origin"))
	if origin != "" {
		if !isBrowserExtensionOrigin(origin) && !allowedOriginWithPolicy(c, origin, policy) {
			c.AbortWithStatusJSON(http.StatusForbidden, gin.H{
				"code":   http.StatusForbidden,
				"data":   nil,
				"msg":    "不允许的跨域来源",
				"reason": service.ReasonForbidden,
			})
			return true
		}
		c.Header("Access-Control-Allow-Origin", origin)
		c.Header("Vary", "Origin, Access-Control-Request-Method, Access-Control-Request-Headers")
	}
	c.Header("Access-Control-Allow-Headers", "Authorization, Content-Type, Accept, Range")
	c.Header("Access-Control-Expose-Headers", "Content-Range, Accept-Ranges, Content-Length")
	c.Header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
	if c.Request.Method == http.MethodOptions {
		c.AbortWithStatus(http.StatusNoContent)
		return true
	}
	c.Next()
	return true
}

func isBrowserExtensionOrigin(origin string) bool {
	parsed, err := url.Parse(origin)
	if err != nil || parsed.Host == "" || parsed.User != nil {
		return false
	}
	if (parsed.Path != "" && parsed.Path != "/") || parsed.RawQuery != "" || parsed.Fragment != "" {
		return false
	}
	scheme := strings.ToLower(parsed.Scheme)
	return scheme == "chrome-extension" || scheme == "moz-extension"
}

// handleCommerceCLI 处理电商扩展子命令，未命中时返回 handled=false 并继续正常服务启动。
func handleCommerceCLI(args []string) (handled bool, err error) {
	if len(args) == 0 {
		return false, nil
	}
	switch strings.ToLower(strings.TrimSpace(args[0])) {
	case "commerce-health":
		return true, runCommerceHealthCLI()
	case "marketing-migrate":
		return true, runCommerceMigrateCLI("marketing-migrate")
	case "douyin-migrate":
		return true, runCommerceMigrateCLI("douyin-migrate")
	default:
		return false, nil
	}
}

func openCommerceCLIDB() (*gorm.DB, func(), error) {
	dataDir := env("CANVAS_BACKEND_DATA_DIR", "data")
	if err := os.MkdirAll(dataDir, 0o755); err != nil {
		return nil, nil, err
	}
	db, err := database.Open(database.Config{
		Driver:  env("CANVAS_DATABASE_DRIVER", "sqlite"),
		DSN:     os.Getenv("DATABASE_URL"),
		DataDir: dataDir,
	})
	if err != nil {
		return nil, nil, err
	}
	if err := database.ConfigurePool(db); err != nil {
		if sqlDB, sqlErr := db.DB(); sqlErr == nil {
			_ = sqlDB.Close()
		}
		return nil, nil, err
	}
	sqlDB, err := db.DB()
	if err != nil {
		return nil, nil, err
	}
	return db, func() { _ = sqlDB.Close() }, nil
}

func runCommerceHealthCLI() error {
	db, closeDB, err := openCommerceCLIDB()
	if err != nil {
		return err
	}
	defer closeDB()
	status, err := database.ReadSchemaStatus(db)
	if err != nil {
		return err
	}
	encoded, err := json.Marshal(status)
	if err != nil {
		return err
	}
	fmt.Println(string(encoded))
	if !status.Ready {
		return fmt.Errorf("commerce schema not ready: current=%d expected=%d commerce=%d/%d", status.Current, status.Expected, status.CommerceCurrent, status.CommerceExpected)
	}
	return nil
}

func runCommerceMigrateCLI(command string) error {
	db, closeDB, err := openCommerceCLIDB()
	if err != nil {
		return err
	}
	defer closeDB()
	if err := database.MigrateSchema(db); err != nil {
		return fmt.Errorf("%s failed: %w", command, err)
	}
	status, err := database.ReadSchemaStatus(db)
	if err != nil {
		return fmt.Errorf("%s status check failed: %w", command, err)
	}
	fmt.Printf("%s completed: schema=%d/%d commerce=%d/%d ready=%v\n", command, status.Current, status.Expected, status.CommerceCurrent, status.CommerceExpected, status.Ready)
	return nil
}
