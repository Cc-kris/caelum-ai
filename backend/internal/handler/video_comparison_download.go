package handler

import (
	"io"
	"net/http"
	"os"
	"strconv"
	"strings"

	"yingce/backend/internal/service"

	"github.com/gin-gonic/gin"
)

// serveVideoComparisonDownload serves the owner-verified comparison MP4 with Range 206 support.
func serveVideoComparisonDownload(c *gin.Context, svc *service.Service) {
	user, err := currentUser(c, svc)
	if err != nil {
		failService(c, err)
		return
	}
	stream, err := svc.OpenVideoComparisonDownload(user.ID, c.Param("runId"), c.GetHeader("Range"))
	if err != nil {
		failService(c, err)
		return
	}
	defer stream.Body.Close()

	mimeType := "video/mp4"
	if stream.Resource != nil && strings.TrimSpace(stream.Resource.MimeType) != "" {
		mimeType = strings.TrimSpace(stream.Resource.MimeType)
	}
	c.Header("Cache-Control", "private, max-age=300")
	c.Header("X-Content-Type-Options", "nosniff")
	c.Header("Accept-Ranges", "bytes")

	if file, ok := stream.Body.(*os.File); ok && stream.Resource != nil {
		c.Header("Content-Type", mimeType)
		http.ServeContent(c.Writer, c.Request, stream.Resource.ID+".mp4", stream.Resource.UpdatedAt, file)
		return
	}
	if seeker, ok := stream.Body.(io.ReadSeeker); ok && stream.Resource != nil {
		c.Header("Content-Type", mimeType)
		http.ServeContent(c.Writer, c.Request, stream.Resource.ID+".mp4", stream.Resource.UpdatedAt, seeker)
		return
	}

	if stream.ContentRange != "" {
		c.Header("Content-Range", stream.ContentRange)
	}
	if stream.ContentLength >= 0 {
		c.Header("Content-Length", strconv.FormatInt(stream.ContentLength, 10))
	}
	status := stream.StatusCode
	if status == 0 {
		status = http.StatusOK
	}
	c.Header("Content-Type", mimeType)
	c.Status(status)
	if c.Request.Method != http.MethodHead {
		_, _ = io.Copy(c.Writer, stream.Body)
	}
}
