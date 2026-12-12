package httpapi

import (
	"errors"
	"net/http"

	"mediavault/internal/driveimport"
)

type createDriveImportRequest struct {
	FolderURL    string `json:"folder_url"`
	CollectionID string `json:"collection_id"`
	APIKey       string `json:"api_key"`
}

func (s *Server) handleCreateDriveImport(w http.ResponseWriter, r *http.Request) {
	if s.driveImport == nil {
		writeError(w, r, http.StatusServiceUnavailable, "drive_import_unavailable", "Google Drive importer is not configured")
		return
	}
	var req createDriveImportRequest
	if err := decodeJSONLimited(r.Body, 16*1024, &req); err != nil {
		writeError(w, r, http.StatusBadRequest, "invalid_json", "invalid drive import payload")
		return
	}
	batch, err := s.driveImport.CreateBatch(r.Context(), driveimport.CreateInput{
		FolderURL:    req.FolderURL,
		CollectionID: req.CollectionID,
		APIKey:       req.APIKey,
	})
	if err != nil {
		if errors.Is(err, driveimport.ErrInvalidDriveURL) {
			writeError(w, r, http.StatusBadRequest, "invalid_drive_url", err.Error())
			return
		}
		writeError(w, r, http.StatusInternalServerError, "internal_error", "failed to create drive import batch")
		return
	}
	writeJSON(w, http.StatusCreated, batch)
}

func (s *Server) handleListDriveImports(w http.ResponseWriter, r *http.Request) {
	if s.driveImport == nil {
		writeJSON(w, http.StatusOK, map[string]any{"items": []any{}})
		return
	}
	batches, err := s.driveImport.ListBatches(r.Context(), 25)
	if err != nil {
		writeError(w, r, http.StatusInternalServerError, "internal_error", "failed to list drive imports")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": batches})
}

func (s *Server) handleGetDriveImport(w http.ResponseWriter, r *http.Request) {
	if s.driveImport == nil {
		writeError(w, r, http.StatusNotFound, "not_found", "drive import batch not found")
		return
	}
	batch, err := s.driveImport.GetBatch(r.Context(), r.PathValue("id"))
	if err != nil {
		if errors.Is(err, driveimport.ErrBatchNotFound) {
			writeError(w, r, http.StatusNotFound, "not_found", "drive import batch not found")
			return
		}
		writeError(w, r, http.StatusInternalServerError, "internal_error", "failed to load drive import batch")
		return
	}
	writeJSON(w, http.StatusOK, batch)
}

func (s *Server) handleCancelDriveImport(w http.ResponseWriter, r *http.Request) {
	if s.driveImport == nil {
		writeError(w, r, http.StatusNotFound, "not_found", "drive import batch not found")
		return
	}
	batch, err := s.driveImport.CancelBatch(r.Context(), r.PathValue("id"))
	if err != nil {
		if errors.Is(err, driveimport.ErrBatchNotFound) {
			writeError(w, r, http.StatusNotFound, "not_found", "drive import batch not found")
			return
		}
		writeError(w, r, http.StatusInternalServerError, "internal_error", "failed to cancel drive import batch")
		return
	}
	writeJSON(w, http.StatusOK, batch)
}

func (s *Server) handleRetryDriveImport(w http.ResponseWriter, r *http.Request) {
	if s.driveImport == nil {
		writeError(w, r, http.StatusNotFound, "not_found", "drive import batch not found")
		return
	}
	batch, err := s.driveImport.RetryBatch(r.Context(), r.PathValue("id"))
	if err != nil {
		if errors.Is(err, driveimport.ErrBatchNotFound) {
			writeError(w, r, http.StatusNotFound, "not_found", "drive import batch not found")
			return
		}
		writeError(w, r, http.StatusInternalServerError, "internal_error", "failed to retry drive import batch")
		return
	}
	writeJSON(w, http.StatusOK, batch)
}
