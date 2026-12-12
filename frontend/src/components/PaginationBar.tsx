import { Pagination, Select } from '@mui/material';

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
    <nav
      aria-label="Phân trang"
      className="inset"
      style={{
        marginTop: '24px',
        padding: '14px 18px',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        flexWrap: 'wrap',
        gap: '14px',
      }}
    >
      <div className="tabular" style={{ fontSize: '0.88rem', color: 'var(--neu-text)', fontWeight: 600 }}>
        Trang {safePage} / {safeTotalPages} · Tổng {totalItems} {itemLabel}
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: '14px', flexWrap: 'wrap' }}>
        {onLimitChange && (
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', fontSize: '0.84rem', color: 'var(--neu-text)' }}>
            <span>Hiển thị</span>
            <Select
              native
              size="small"
              aria-label="Số mục mỗi trang"
              value={limit}
              onChange={(e) => onLimitChange(Number(e.target.value))}
            >
              {pageSizeOptions.map((opt) => (
                <option key={opt} value={opt}>
                  {opt} / trang
                </option>
              ))}
            </Select>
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
              minWidth: '40px',
              minHeight: '40px',
              fontVariantNumeric: 'tabular-nums',
            },
          }}
        />
      </div>
    </nav>
  );
}
