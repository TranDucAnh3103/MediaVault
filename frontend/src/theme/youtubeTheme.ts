import { createTheme } from '@mui/material/styles';
import type { ThemeMode } from '../context/ThemeContext';

export function createYouTubeTheme(mode: ThemeMode) {
  const isDark = mode === 'dark';

  const bgBase = isDark ? '#0F0F0F' : '#FFFFFF';
  const bgSurface = isDark ? '#181818' : '#F9F9F9';
  const bgChip = isDark ? '#272727' : '#F2F2F2';
  const bgChipHover = isDark ? '#3F3F3F' : '#E5E5E5';
  const textPrimary = isDark ? '#F1F1F1' : '#0F0F0F';
  const textSecondary = isDark ? '#AAAAAA' : '#606060';
  const borderSubtle = isDark ? 'rgba(255, 255, 255, 0.12)' : 'rgba(0, 0, 0, 0.12)';
  const focusRing = isDark ? '#3EA6FF' : '#065FD4';

  return createTheme({
    palette: {
      mode,
      background: {
        default: bgBase,
        paper: bgSurface,
      },
      primary: {
        main: textPrimary,
        dark: isDark ? '#D9D9D9' : '#272727',
        light: textSecondary,
        contrastText: bgBase,
      },
      secondary: {
        main: isDark ? '#3EA6FF' : '#065FD4',
        contrastText: isDark ? '#0F0F0F' : '#FFFFFF',
      },
      error: {
        main: isDark ? '#DC2626' : '#CC0000',
        contrastText: '#FFFFFF',
      },
      warning: {
        main: isDark ? '#F59E0B' : '#B45309',
      },
      success: {
        main: isDark ? '#22C55E' : '#15803D',
      },
      text: {
        primary: textPrimary,
        secondary: textSecondary,
      },
      divider: borderSubtle,
    },
    typography: {
      fontFamily: "'Plus Jakarta Sans Variable', 'Plus Jakarta Sans', system-ui, -apple-system, sans-serif",
      h1: {
        fontSize: 'clamp(1.35rem, 2.5vw, 1.85rem)',
        fontWeight: 700,
        color: textPrimary,
        letterSpacing: '-0.015em',
        lineHeight: 1.25,
      },
      h2: {
        fontSize: '1.15rem',
        fontWeight: 700,
        color: textPrimary,
      },
      h3: {
        fontSize: '0.98rem',
        fontWeight: 600,
        color: textPrimary,
      },
      body1: {
        color: textPrimary,
      },
      body2: {
        color: textSecondary,
      },
    },
    shape: {
      borderRadius: 12,
    },
    components: {
      MuiCssBaseline: {
        styleOverrides: {
          body: {
            backgroundColor: bgBase,
            color: textPrimary,
          },
        },
      },
      MuiPaper: {
        defaultProps: {
          elevation: 0,
        },
        styleOverrides: {
          root: {
            backgroundColor: bgSurface,
            backgroundImage: 'none',
            borderRadius: 12,
            border: `1px solid ${borderSubtle}`,
            color: textPrimary,
          },
        },
      },
      MuiCard: {
        defaultProps: {
          elevation: 0,
        },
        styleOverrides: {
          root: {
            backgroundColor: 'transparent',
            backgroundImage: 'none',
            borderRadius: 12,
            border: 'none',
            boxShadow: 'none',
          },
        },
      },
      MuiButton: {
        defaultProps: {
          disableElevation: true,
          disableRipple: true,
        },
        variants: [
          {
            props: { variant: 'contained', color: 'primary' },
            style: {
              backgroundColor: textPrimary,
              color: bgBase,
              '&:hover': {
                backgroundColor: isDark ? '#D9D9D9' : '#272727',
              },
            },
          },
          {
            props: { variant: 'contained', color: 'error' },
            style: {
              backgroundColor: isDark ? '#DC2626' : '#CC0000',
              color: '#FFFFFF',
              '&:hover': {
                backgroundColor: isDark ? '#B91C1C' : '#A30000',
              },
            },
          },
        ],
        styleOverrides: {
          root: {
            minWidth: '40px',
            minHeight: '38px',
            padding: '7px 16px',
            borderRadius: 9999,
            textTransform: 'none',
            fontWeight: 600,
            fontSize: '0.88rem',
            color: textPrimary,
            backgroundColor: bgChip,
            transition: 'background-color 140ms ease, color 140ms ease',
            '&:hover': {
              backgroundColor: bgChipHover,
            },
            '&.Mui-focusVisible': {
              outline: `2px solid ${focusRing}`,
              outlineOffset: '2px',
            },
            '&.Mui-disabled': {
              opacity: 0.45,
              color: textSecondary,
            },
            '@media (prefers-reduced-motion: reduce)': {
              transition: 'none',
            },
          },
          sizeSmall: {
            minHeight: '34px',
            padding: '5px 12px',
            fontSize: '0.84rem',
          },
        },
      },
      MuiOutlinedInput: {
        styleOverrides: {
          root: {
            borderRadius: 10,
            backgroundColor: isDark ? '#121212' : '#FFFFFF',
            color: textPrimary,
            '& .MuiOutlinedInput-notchedOutline': {
              borderColor: borderSubtle,
            },
            '&:hover .MuiOutlinedInput-notchedOutline': {
              borderColor: isDark ? 'rgba(255, 255, 255, 0.25)' : 'rgba(0, 0, 0, 0.28)',
            },
            '&.Mui-focused .MuiOutlinedInput-notchedOutline': {
              borderColor: focusRing,
              borderWidth: '1.5px',
            },
          },
          input: {
            padding: '9px 12px',
          },
        },
      },
      MuiSelect: {
        styleOverrides: {
          root: {
            borderRadius: 10,
            backgroundColor: bgChip,
            color: textPrimary,
          },
        },
      },
      MuiLinearProgress: {
        styleOverrides: {
          root: {
            height: '4px',
            borderRadius: 9999,
            backgroundColor: isDark ? 'rgba(255, 255, 255, 0.2)' : 'rgba(0, 0, 0, 0.14)',
            overflow: 'hidden',
          },
          bar: {
            borderRadius: 9999,
            backgroundColor: '#FF0033',
          },
        },
      },
      MuiChip: {
        styleOverrides: {
          root: {
            backgroundColor: bgChip,
            color: textPrimary,
            fontWeight: 600,
            borderRadius: 8,
          },
        },
      },
      MuiCheckbox: {
        styleOverrides: {
          root: {
            color: textSecondary,
            '&.Mui-checked': {
              color: focusRing,
            },
          },
        },
      },
      MuiPaginationItem: {
        styleOverrides: {
          root: {
            color: textPrimary,
            '&.Mui-selected': {
              backgroundColor: textPrimary,
              color: bgBase,
              fontWeight: 700,
              '&:hover': {
                backgroundColor: isDark ? '#D9D9D9' : '#272727',
              },
            },
          },
        },
      },
      MuiTableCell: {
        styleOverrides: {
          root: {
            borderBottom: `1px solid ${borderSubtle}`,
            color: textPrimary,
          },
          head: {
            color: textSecondary,
            fontWeight: 600,
            backgroundColor: bgSurface,
          },
        },
      },
    },
  });
}
