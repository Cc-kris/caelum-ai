package service

import "yingce/backend/internal/app"

const (
	PoseLibraryKindPose       = app.PoseLibraryKindPose
	PoseLibraryKindGarment    = app.PoseLibraryKindGarment
	PoseLibraryMaxImportBytes = app.PoseLibraryMaxImportBytes
	PoseLibraryMaxImageBytes  = app.PoseLibraryMaxImageBytes
	PoseLibraryFileThumb      = app.PoseLibraryFileThumb
	PoseLibraryFileImage      = app.PoseLibraryFileImage
)

func NormalizePoseLibrary(raw string) (string, error) {
	return app.NormalizePoseLibrary(raw)
}

type PoseLibraryFileVariant = app.PoseLibraryFileVariant
type PoseLibraryCatalogQuery = app.PoseLibraryCatalogQuery
type PoseLibraryAdminQuery = app.PoseLibraryAdminQuery
type PoseLibraryImportRequest = app.PoseLibraryImportRequest
type PoseLibrarySyncRequest = app.PoseLibrarySyncRequest
type PoseLibraryUpdateItemRequest = app.PoseLibraryUpdateItemRequest
type PoseLibraryBulkRequest = app.PoseLibraryBulkRequest
type PoseLibraryCreateItemRequest = app.PoseLibraryCreateItemRequest
