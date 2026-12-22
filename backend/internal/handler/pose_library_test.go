package handler

import (
	"bytes"
	"encoding/json"
	"image"
	"image/color"
	"image/png"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"

	"yingce/backend/internal/database"
	"yingce/backend/internal/model"
	"yingce/backend/internal/repository"
	"yingce/backend/internal/service"
)

func poseLibraryTestPNG(t *testing.T) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, 12, 12))
	for y := 0; y < 12; y++ {
		for x := 0; x < 12; x++ {
			img.Set(x, y, color.RGBA{R: 80, G: 120, B: 200, A: 255})
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func poseLibraryMultipartPost(t *testing.T, router *gin.Engine, target string, fields map[string]string, fileField, fileName string, fileBytes []byte, status int) []byte {
	t.Helper()
	var body bytes.Buffer
	writer := multipart.NewWriter(&body)
	for key, val := range fields {
		if err := writer.WriteField(key, val); err != nil {
			t.Fatal(err)
		}
	}
	part, err := writer.CreateFormFile(fileField, fileName)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := part.Write(fileBytes); err != nil {
		t.Fatal(err)
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest(http.MethodPost, target, &body)
	req.Header.Set("Content-Type", writer.FormDataContentType())
	req.AddCookie(&http.Cookie{Name: service.SessionCookieName, Value: "github-session.github-test-token"})
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	if rec.Code != status {
		t.Fatalf("POST %s: status %d, want %d: %s", target, rec.Code, status, rec.Body.String())
	}
	return rec.Body.Bytes()
}

func TestPoseLibraryDualKindIsolation(t *testing.T) {
	router, db, dir := newGitHubSkillHTTPTest(t)
	if err := database.MigrateSchema(db); err != nil {
		t.Fatal(err)
	}
	if err := db.Model(&model.User{}).Where("id = ?", "github-owner").Update("role", model.UserRoleAdmin).Error; err != nil {
		t.Fatal(err)
	}
	svc := service.New(repository.New(db), dir)
	t.Cleanup(func() { _ = svc.Close() })
	previousRuntime := runtimeService
	runtimeService = svc
	t.Cleanup(func() { runtimeService = previousRuntime })
	RegisterPoseLibraryRoutes(router.Group("/api"), svc)

	img := poseLibraryTestPNG(t)
	var createPoseResp struct {
		Data struct {
			Item struct {
				ID      string `json:"id"`
				Library string `json:"library"`
			} `json:"item"`
		} `json:"data"`
	}
	raw := poseLibraryMultipartPost(t, router, "/api/admin/pose-library/items", map[string]string{
		"name": "默认姿势", "category": "站姿", "angle": "正面",
	}, "file", "pose.png", img, http.StatusOK)
	if err := json.Unmarshal(raw, &createPoseResp); err != nil {
		t.Fatal(err)
	}
	if createPoseResp.Data.Item.Library != service.PoseLibraryKindPose {
		t.Fatalf("expected default library=pose, got %q", createPoseResp.Data.Item.Library)
	}

	var createGarmentResp struct {
		Data struct {
			Item struct {
				ID      string `json:"id"`
				Library string `json:"library"`
			} `json:"item"`
		} `json:"data"`
	}
	raw = poseLibraryMultipartPost(t, router, "/api/admin/pose-library/items", map[string]string{
		"library": "garment", "name": "风衣外套", "category": "外套", "angle": "正面",
	}, "file", "garment.png", img, http.StatusOK)
	if err := json.Unmarshal(raw, &createGarmentResp); err != nil {
		t.Fatal(err)
	}
	if createGarmentResp.Data.Item.Library != service.PoseLibraryKindGarment {
		t.Fatalf("expected library=garment, got %q", createGarmentResp.Data.Item.Library)
	}

	// Catalog queries: default -> pose, garment -> garment, invalid -> 400.
	type catalogResp struct {
		Data struct {
			Total int `json:"total"`
			Poses []struct {
				Library string `json:"library"`
				Name    string `json:"name"`
			} `json:"poses"`
		} `json:"data"`
	}
	var defCat catalogResp
	if err := json.Unmarshal(githubSkillHTTPRequest(t, router, http.MethodGet, "/api/pose-library/poses", "", true, http.StatusOK), &defCat); err != nil {
		t.Fatal(err)
	}
	if defCat.Data.Total != 1 || len(defCat.Data.Poses) != 1 || defCat.Data.Poses[0].Library != "pose" || defCat.Data.Poses[0].Name != "默认姿势" {
		t.Fatalf("unexpected default catalog: %+v", defCat)
	}

	var garCat catalogResp
	if err := json.Unmarshal(githubSkillHTTPRequest(t, router, http.MethodGet, "/api/pose-library/poses?library=garment", "", true, http.StatusOK), &garCat); err != nil {
		t.Fatal(err)
	}
	if garCat.Data.Total != 1 || len(garCat.Data.Poses) != 1 || garCat.Data.Poses[0].Library != "garment" || garCat.Data.Poses[0].Name != "风衣外套" {
		t.Fatalf("unexpected garment catalog: %+v", garCat)
	}

	githubSkillHTTPRequest(t, router, http.MethodGet, "/api/pose-library/poses?library=invalid", "", true, http.StatusBadRequest)

	// Admin queries and invalid mutations return 400.
	githubSkillHTTPRequest(t, router, http.MethodGet, "/api/admin/pose-library/items?library=invalid", "", true, http.StatusBadRequest)
	githubSkillHTTPRequest(t, router, http.MethodPost, "/api/admin/pose-library/sync", `{"library":"invalid"}`, true, http.StatusBadRequest)
	poseLibraryMultipartPost(t, router, "/api/admin/pose-library/items", map[string]string{
		"library": "invalid", "name": "bad",
	}, "file", "bad.png", img, http.StatusBadRequest)
	poseLibraryMultipartPost(t, router, "/api/admin/pose-library/import", map[string]string{
		"library": "invalid", "systems": `["女装"]`,
	}, "file", "pack.json", []byte(`[]`), http.StatusBadRequest)

	var adminGarment struct {
		Data struct {
			Total int `json:"total"`
			Items []struct {
				ID      string `json:"id"`
				Library string `json:"library"`
			} `json:"items"`
		} `json:"data"`
	}
	if err := json.Unmarshal(githubSkillHTTPRequest(t, router, http.MethodGet, "/api/admin/pose-library/items?library=garment", "", true, http.StatusOK), &adminGarment); err != nil {
		t.Fatal(err)
	}
	if adminGarment.Data.Total != 1 || adminGarment.Data.Items[0].ID != createGarmentResp.Data.Item.ID || adminGarment.Data.Items[0].Library != "garment" {
		t.Fatalf("unexpected admin garment list: %+v", adminGarment)
	}

	// UsePoseLibraryItems returns library field.
	body, err := json.Marshal(map[string]any{"ids": []string{createPoseResp.Data.Item.ID, createGarmentResp.Data.Item.ID}})
	if err != nil {
		t.Fatal(err)
	}
	var useResp struct {
		Data struct {
			Items []struct {
				ItemID  string `json:"itemId"`
				Library string `json:"library"`
			} `json:"items"`
		} `json:"data"`
	}
	if err := json.Unmarshal(githubSkillHTTPRequest(t, router, http.MethodPost, "/api/pose-library/use", string(body), true, http.StatusOK), &useResp); err != nil {
		t.Fatal(err)
	}
	if len(useResp.Data.Items) != 2 || useResp.Data.Items[0].Library != "pose" || useResp.Data.Items[1].Library != "garment" {
		t.Fatalf("unexpected use response: %+v", useResp)
	}
}
