package handler

import (
	_ "embed"
	"net/http"

	"github.com/gin-gonic/gin"
)

//go:embed assets/caelum-marketing-assistant.zip
var embeddedMarketingExtensionZIP []byte

const marketingExtensionZIPFileName = "caelum-marketing-assistant.zip"

func serveMarketingExtensionBundle(c *gin.Context) {
	c.Header("Content-Type", "application/zip")
	c.Header("Content-Disposition", `attachment; filename="`+marketingExtensionZIPFileName+`"`)
	c.Header("Cache-Control", "private, no-store")
	c.Header("X-Content-Type-Options", "nosniff")
	c.Data(http.StatusOK, "application/zip", embeddedMarketingExtensionZIP)
}
