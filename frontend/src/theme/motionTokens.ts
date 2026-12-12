export const EASE_OUT = [0.23, 1, 0.32, 1] as const;
export const EASE_SOFT = [0.215, 0.61, 0.355, 1] as const;

export const SPRING_PRESS = {
  type: 'spring' as const,
  stiffness: 550,
  damping: 30,
  restSpeed: 10,
};

export const SPRING_SELECTION = {
  type: 'spring' as const,
  stiffness: 300,
  damping: 30,
};

export const PAGE_TRANSITION = {
  duration: 0.24,
  ease: EASE_OUT,
};

export const TAB_TRANSITION = {
  duration: 0.2,
  ease: EASE_OUT,
};

export const PANEL_TRANSITION = {
  duration: 0.22,
  ease: EASE_SOFT,
};
