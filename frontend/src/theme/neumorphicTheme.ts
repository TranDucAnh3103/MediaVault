import { createTheme } from '@mui/material/styles';

const NEU_BASE = '#E8E8E8';
const NEU_LIGHT = '#FFFFFF';
const NEU_DARK = '#D0D0D0';
const NEU_ACCENT = '#7B68EE';
const NEU_ACCENT_SOFT = '#9370DB';
const NEU_HEADING = '#3F3F46';
const NEU_TEXT = '#52525B';

const SHADOW_CARD = `-10px -10px 30px ${NEU_LIGHT}, 10px 10px 30px ${NEU_DARK}`;
const SHADOW_BUTTON = `-5px -5px 15px ${NEU_LIGHT}, 5px 5px 15px ${NEU_DARK}`;
const SHADOW_INSET = `inset -5px -5px 15px ${NEU_LIGHT}, inset 5px 5px 15px ${NEU_DARK}`;
const SHADOW_TRACK = `inset -2px -2px 5px ${NEU_LIGHT}, inset 2px 2px 5px ${NEU_DARK}`;

export const neumorphicTheme = createTheme({
  palette: {
    mode: 'light',
    background: {
      default: NEU_BASE,
      paper: NEU_BASE,
    },
    primary: {
      main: NEU_ACCENT,
      dark: '#624DE3',
      light: NEU_ACCENT_SOFT,
      contrastText: '#FFFFFF',
    },
    secondary: {
      main: NEU_ACCENT_SOFT,
      contrastText: '#FFFFFF',
    },
    error: {
      main: '#C53030',
    },
    warning: {
      main: '#975A16',
    },
    success: {
      main: '#276749',
    },
    text: {
      primary: NEU_HEADING,
      secondary: NEU_TEXT,
    },
  },
  typography: {
    fontFamily: "'Plus Jakarta Sans Variable', 'Plus Jakarta Sans', system-ui, -apple-system, sans-serif",
    h1: {
      fontSize: 'clamp(2rem, 4.5vw, 3rem)',
      fontWeight: 600,
      color: NEU_HEADING,
      letterSpacing: '-0.025em',
      lineHeight: 1.15,
    },
    h2: {
      fontSize: '1.2rem',
      fontWeight: 600,
      color: NEU_HEADING,
    },
    h3: {
      fontSize: '1rem',
      fontWeight: 600,
      color: NEU_HEADING,
    },
    body1: {
      color: NEU_TEXT,
    },
    body2: {
      color: NEU_TEXT,
    },
  },
  shape: {
    borderRadius: 20,
  },
  components: {
    MuiCssBaseline: {
      styleOverrides: {
        body: {
          backgroundColor: NEU_BASE,
          color: NEU_TEXT,
        },
      },
    },
    MuiPaper: {
      defaultProps: {
        elevation: 0,
      },
      styleOverrides: {
        root: {
          backgroundColor: NEU_BASE,
          backgroundImage: 'none',
          borderRadius: 24,
          boxShadow: SHADOW_CARD,
          color: NEU_TEXT,
        },
      },
    },
    MuiCard: {
      defaultProps: {
        elevation: 0,
      },
      styleOverrides: {
        root: {
          backgroundColor: NEU_BASE,
          backgroundImage: 'none',
          borderRadius: 24,
          boxShadow: SHADOW_CARD,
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
            minWidth: '4.25rem',
            minHeight: '3.5rem',
            fontSize: '1.05rem',
            padding: '0.75rem 1.75rem',
            backgroundColor: NEU_BASE,
            color: '#533FD6',
            boxShadow: `-7px -7px 20px ${NEU_LIGHT}, 7px 7px 20px ${NEU_DARK}, inset 0 0 0 1.5px rgba(123, 104, 238, 0.28)`,
            '&:hover': {
              backgroundColor: NEU_BASE,
              boxShadow: `-9px -9px 24px ${NEU_LIGHT}, 9px 9px 24px ${NEU_DARK}, inset 0 0 0 2px rgba(123, 104, 238, 0.48)`,
            },
            '&:active': {
              boxShadow: SHADOW_INSET,
            },
          },
        },
        {
          props: { variant: 'contained', color: 'error' },
          style: {
            backgroundColor: NEU_BASE,
            color: '#C53030',
            boxShadow: `${SHADOW_BUTTON}, inset 0 0 0 1.5px rgba(197, 48, 48, 0.25)`,
            '&:hover': {
              backgroundColor: NEU_BASE,
              boxShadow: `-7px -7px 18px ${NEU_LIGHT}, 7px 7px 18px ${NEU_DARK}, inset 0 0 0 2px rgba(197, 48, 48, 0.42)`,
            },
            '&:active': {
              boxShadow: SHADOW_INSET,
            },
          },
        },
      ],
      styleOverrides: {
        root: {
          minWidth: '3.5rem',
          minHeight: '3rem',
          padding: '0.65rem 1.35rem',
          border: 0,
          borderRadius: 9999,
          textTransform: 'none',
          fontWeight: 600,
          color: NEU_HEADING,
          backgroundColor: NEU_BASE,
          boxShadow: SHADOW_BUTTON,
          transition: 'box-shadow 150ms ease, transform 150ms ease',
          '&:hover': {
            backgroundColor: NEU_BASE,
            boxShadow: `-7px -7px 18px ${NEU_LIGHT}, 7px 7px 18px ${NEU_DARK}`,
          },
          '&:active': {
            boxShadow: SHADOW_INSET,
          },
          '&.Mui-focusVisible': {
            outline: `3px solid ${NEU_ACCENT}`,
            outlineOffset: '4px',
          },
          '&.Mui-disabled': {
            opacity: 0.55,
            color: NEU_TEXT,
            boxShadow: SHADOW_INSET,
          },
          '@media (prefers-reduced-motion: reduce)': {
            transition: 'none',
          },
        },
        sizeSmall: {
          minHeight: '2.5rem',
          minWidth: '2.5rem',
          padding: '0.45rem 1rem',
          fontSize: '0.88rem',
        },
      },
    },
    MuiOutlinedInput: {
      styleOverrides: {
        root: {
          borderRadius: '1rem',
          backgroundColor: NEU_BASE,
          boxShadow: SHADOW_INSET,
          color: NEU_HEADING,
          '& .MuiOutlinedInput-notchedOutline': {
            border: 0,
          },
          '&.Mui-focused': {
            outline: `3px solid ${NEU_ACCENT}`,
            outlineOffset: '3px',
          },
        },
        input: {
          padding: '12px 16px',
        },
      },
    },
    MuiLinearProgress: {
      styleOverrides: {
        root: {
          height: '0.5rem',
          borderRadius: 9999,
          backgroundColor: NEU_BASE,
          boxShadow: SHADOW_TRACK,
          overflow: 'hidden',
        },
        bar: {
          borderRadius: 9999,
          background: `linear-gradient(145deg, ${NEU_ACCENT}, ${NEU_ACCENT_SOFT})`,
        },
      },
    },
    MuiChip: {
      styleOverrides: {
        root: {
          backgroundColor: NEU_BASE,
          color: NEU_HEADING,
          fontWeight: 600,
          borderRadius: 9999,
          boxShadow: `-4px -4px 10px ${NEU_LIGHT}, 4px 4px 10px ${NEU_DARK}`,
        },
      },
    },
    MuiCheckbox: {
      styleOverrides: {
        root: {
          color: NEU_TEXT,
          '&.Mui-checked': {
            color: NEU_ACCENT,
          },
        },
      },
    },
    MuiTableCell: {
      styleOverrides: {
        root: {
          borderBottom: '1px solid rgba(208, 208, 208, 0.55)',
          color: NEU_TEXT,
        },
        head: {
          color: NEU_HEADING,
          fontWeight: 600,
          backgroundColor: NEU_BASE,
        },
      },
    },
  },
});
