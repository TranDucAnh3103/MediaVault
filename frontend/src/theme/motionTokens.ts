import type { Transition } from 'motion/react';

export const EASE_OUT: [number, number, number, number] = [0.2, 0.9, 0.25, 1];
export const EASE_POP: [number, number, number, number] = [0.2, 1.4, 0.4, 1];

export const PAGE_TRANSITION: Transition = {
  duration: 0.24,
  ease: EASE_OUT,
};

export const PANEL_TRANSITION: Transition = {
  duration: 0.2,
  ease: EASE_POP,
};

export const TAB_TRANSITION: Transition = {
  duration: 0.18,
  ease: EASE_OUT,
};

export const SPRING_PRESS: Transition = {
  type: 'spring',
  stiffness: 460,
  damping: 26,
  mass: 0.85,
};

export const SPRING_SELECTION: Transition = {
  type: 'spring',
  stiffness: 480,
  damping: 32,
};
