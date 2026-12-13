import { createTheme } from '@mui/material/styles';
import type { ThemeMode } from '../context/ThemeContext';

export function createYouTubeTheme(mode: ThemeMode) {
  const isDark = mode === 'dark';

  const bgBase = isDark ? '#0f0e24' : '#dcd6ff';
  const bgSurface = isDark ? '#181736' : '#ffffff';
  const bgElevated = isDark ? '#211f48' : '#f8f6ff';
  const textPrimary = isDark ? '#f4f2ff' : '#17154a';
  const textSecondary = isDark ? '#b9b4e3' : '#534f88';
  const borderInk = isDark ? '#484499' : '#17154a';
  const accentPrimary = isDark ? '#7474ff' : '#3b3bff';
  const accentPink = isDark ? '#ff4fa3' : '#d6247a';

  return createTheme({
    palette: {
      mode,
      background: {
        default: bgBase,
        paper: bgSurface,
      },
      primary: {
        main: accentPrimary,
        dark: isDark ? '#5858e6' : '#2424d9',
        light: isDark ? '#9898ff' : '#6f6fff',
        contrastText: '#ffffff',
      },
      secondary: {
        main: accentPink,
        contrastText: '#ffffff',
      },
      error: {
        main: isDark ? '#ff6b8b' : '#cc0033',
      },
      warning: {
        main: isDark ? '#ffd43b' : '#92400e',
      },
      success: {
        main: isDark ? '#4ade80' : '#15803d',
      },
      text: {
        primary: textPrimary,
        secondary: textSecondary,
      },
      divider: isDark ? 'rgba(140, 136, 255, 0.24)' : 'rgba(23, 21, 74, 0.18)',
    },
    shape: {
      borderRadius: 12,
    },
    typography: {
      fontFamily: "'Space Grotesk', system-ui, -apple-system, sans-serif",
      h1: {
        fontFamily: "'Bricolage Grotesque', 'Space Grotesk', system-ui, sans-serif",
        fontSize: 'clamp(1.4rem, 2.5vw, 1.9rem)',
        fontWeight: 800,
        letterSpacing: '-0.025em',
      },
      h2: {
        fontFamily: "'Bricolage Grotesque', 'Space Grotesk', system-ui, sans-serif",
        fontSize: '1.25rem',
        fontWeight: 700,
        letterSpacing: '-0.02em',
      },
      h3: {
        fontFamily: "'Bricolage Grotesque', 'Space Grotesk', system-ui, sans-serif",
        fontSize: '1.06rem',
        fontWeight: 700,
      },
      button: {
        textTransform: 'none',
        fontWeight: 700,
        letterSpacing: 0,
      },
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
        styleOverrides: {
          root: {
            backgroundImage: 'none',
            backgroundColor: bgSurface,
            border: `2px solid ${borderInk}`,
          },
        },
      },
      MuiButton: {
        defaultProps: {
          disableElevation: true,
        },
        styleOverrides: {
          root: {
            borderRadius: 9999,
            minHeight: 40,
            padding: '8px 18px',
            fontWeight: 700,
            whiteSpace: 'nowrap',
            border: `2px solid ${borderInk}`,
            boxShadow: isDark ? '0 3px 0 #070614' : '0 3px 0 #17154a',
            transition: 'transform 140ms cubic-bezier(0.2, 1.4, 0.4, 1), box-shadow 140ms ease, background-color 140ms ease',
            '&:hover': {
              boxShadow: isDark ? '0 5px 0 #070614' : '0 5px 0 #17154a',
            },
            '&:active': {
              transform: 'translateY(1px)',
              boxShadow: isDark ? '0 1px 0 #070614' : '0 1px 0 #17154a',
            },
            '&.Mui-disabled': {
              color: isDark ? 'rgba(244, 242, 255, 0.56)' : 'rgba(23, 21, 74, 0.48)',
              borderColor: isDark ? 'rgba(140, 136, 255, 0.34)' : 'rgba(23, 21, 74, 0.28)',
              backgroundColor: isDark ? 'rgba(33, 31, 72, 0.65)' : 'rgba(236, 232, 255, 0.6)',
              boxShadow: 'none',
            },
            '&.MuiButton-containedPrimary': {
              backgroundColor: accentPrimary,
              color: '#ffffff',
              '&:hover': {
                backgroundColor: isDark ? '#5c5cf2' : '#2929e0',
              },
              '&.Mui-disabled': {
                backgroundColor: isDark ? 'rgba(116, 116, 255, 0.28)' : 'rgba(59, 59, 255, 0.26)',
                color: isDark ? 'rgba(244, 242, 255, 0.78)' : 'rgba(23, 21, 74, 0.65)',
              },
            },
          },
          outlined: {
            backgroundColor: bgElevated,
            color: textPrimary,
            borderColor: borderInk,
            '&:hover': {
              borderColor: accentPrimary,
              backgroundColor: bgElevated,
            },
          },
          text: {
            color: isDark ? '#dcd8ff' : textPrimary,
            backgroundColor: isDark ? 'rgba(41, 39, 86, 0.72)' : 'rgba(236, 232, 255, 0.78)',
            border: `1.5px solid ${isDark ? 'rgba(140, 136, 255, 0.42)' : 'rgba(23, 21, 74, 0.28)'}`,
            boxShadow: 'none',
            '&:hover': {
              transform: 'none',
              boxShadow: 'none',
              backgroundColor: isDark ? 'rgba(116, 116, 255, 0.24)' : 'rgba(59, 59, 255, 0.12)',
              borderColor: accentPrimary,
            },
          },
        },
      },
      MuiChip: {
        styleOverrides: {
          root: {
            borderRadius: 9999,
            fontWeight: 700,
            border: `1.5px solid ${borderInk}`,
            backgroundColor: bgElevated,
            color: textPrimary,
          },
        },
      },
      MuiPaginationItem: {
        styleOverrides: {
          root: {
            borderRadius: 10,
            fontWeight: 700,
            color: textPrimary,
            border: `1.5px solid ${borderInk}`,
            '&.Mui-selected': {
              backgroundColor: '#c8ff3c',
              color: '#17154a',
              borderColor: '#17154a',
            },
          },
        },
      },
      MuiLinearProgress: {
        styleOverrides: {
          root: {
            borderRadius: 9999,
            height: 8,
            border: `1.5px solid ${borderInk}`,
            backgroundColor: isDark ? 'rgba(255,255,255,0.08)' : 'rgba(23,21,74,0.1)',
          },
          bar: {
            borderRadius: 9999,
            backgroundColor: accentPrimary,
          },
        },
      },
    },
  });
}
