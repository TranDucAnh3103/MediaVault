import { Pagination } from '@mui/material';
import { ChevronLeft, ChevronRight } from 'lucide-react';

interface PaginationBarProps {
  page: number;
  totalPages: number;
  totalItems: number;
  limit: number;
  pageSizeOptions?: number[];
  itemLabel?: string;
  onPageChange: (nextPage: number) => void;
  onLimitChange?: (nextLimit: number) => void;
}

export function PaginationBar({
  page,
  totalPages,
  totalItems,
  limit,
  pageSizeOptions = [12, 24, 48],
  itemLabel = 'mục',
  onPageChange,
  onLimitChange,
}: PaginationBarProps) {
  if (totalItems === 0 && page <= 1) {
    return null;
  }

  const safeTotalPages = Math.max(1, totalPages);
  const safePage = Math.min(Math.max(1, page), safeTotalPages);

  return (
    <nav aria-label="Phân trang" className="yt-pagination">
      <div className="yt-pagination-desktop">
        <div className="tabular" style={{ fontSize: '0.86rem', color: 'var(--text-secondary)', fontWeight: 600 }}>
          Trang {safePage} / {safeTotalPages} · Tổng {totalItems} {itemLabel}
        </div>

        <div className="yt-flex-row">
          {onLimitChange && (
            <label className="yt-flex-row" style={{ gap: '8px', fontSize: '0.84rem', color: 'var(--text-secondary)' }}>
              <span>Hiển thị</span>
              <select
                className="yt-select"
                aria-label="Số mục mỗi trang"
                value={limit}
                onChange={(e) => onLimitChange(Number(e.target.value))}
              >
                {pageSizeOptions.map((opt) => (
                  <option key={opt} value={opt}>
                    {opt} / trang
                  </option>
                ))}
              </select>
            </label>
          )}

          <Pagination
            page={safePage}
            count={safeTotalPages}
            color="primary"
            shape="rounded"
            siblingCount={1}
            boundaryCount={1}
            onChange={(_e, next) => onPageChange(next)}
            sx={{
              '& .MuiPaginationItem-root': {
                minWidth: '38px',
                minHeight: '38px',
                fontVariantNumeric: 'tabular-nums',
              },
            }}
          />
        </div>
      </div>

      <div className="yt-pagination-mobile">
        <button
          type="button"
          className="yt-chip"
          disabled={safePage <= 1}
          onClick={() => onPageChange(safePage - 1)}
          aria-label="Trang trước"
        >
          <ChevronLeft size={16} aria-hidden="true" />
          <span>Trước</span>
        </button>

        <span className="tabular yt-pagination-mobile-info">
          Trang {safePage} / {safeTotalPages} · {totalItems} {itemLabel}
        </span>

        <button
          type="button"
          className="yt-chip"
          disabled={safePage >= safeTotalPages}
          onClick={() => onPageChange(safePage + 1)}
          aria-label="Trang sau"
        >
          <span>Sau</span>
          <ChevronRight size={16} aria-hidden="true" />
        </button>
      </div>
    </nav>
  );
}
