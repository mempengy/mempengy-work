import type { Theme } from '../types';

export const theme: Theme = {
  id: 'pengy-default',
  brand: { appName: 'Mempengy Work', shortName: 'Mempengy', codeName: 'Mempengy Code', persona: 'Pengy' },
  colors: {
    members: ['#7c3aed', '#e8590c', '#0ca678', '#1c3d8c', '#d6336c', '#f08c00', '#1098ad', '#5c940d'],
    status: { done: '#1d9e75', waiting: '#ef9f27', blocked: '#e24b4a' },
    cursor: { accent: '#d97757', label: '#111', onLabel: '#fff', shadow: 'rgba(0,0,0,0.4)', labelShadow: 'rgba(0,0,0,0.25)' },
    pin: { fill: '#c4520f', ink: '#ffffff' },
    print: { ink: '#111', muted: '#444', panel: '#f4f4f5', rule: '#bbb', link: '#1d4ed8' },
    signInText: '#222',
    dragIndicator: {
      accent: '#ea662a',
      onAccent: '#fff',
      light: {
        pillBg: 'rgba(255, 255, 255, 0.95)',
        pillFg: '#26231f',
        pillBorder: 'rgba(38, 35, 31, 0.10)',
        ghostBg: 'rgba(255, 253, 250, 0.84)',
        ghostBorder: 'rgba(234, 102, 42, 0.58)',
        ghostBarBorder: 'rgba(234, 102, 42, 0.22)',
        dotMuted: 'rgba(234, 102, 42, 0.38)',
        mutedFg: 'rgba(38, 35, 31, 0.62)'
      },
      dark: {
        pillBg: 'rgba(36, 34, 31, 0.92)',
        pillFg: '#f5f2ed',
        pillBorder: 'rgba(255, 255, 255, 0.14)',
        ghostBg: 'rgba(30, 28, 26, 0.80)',
        ghostBorder: 'rgba(244, 114, 48, 0.65)',
        ghostBarBorder: 'rgba(244, 114, 48, 0.25)',
        dotMuted: 'rgba(244, 114, 48, 0.45)',
        mutedFg: 'rgba(245, 242, 237, 0.7)'
      },
      shadowPill: '0 12px 26px -6px rgba(0, 0, 0, 0.14), 0 3px 8px -2px rgba(0, 0, 0, 0.06)',
      shadowGhost: '0 16px 36px -10px rgba(0, 0, 0, 0.18), 0 4px 12px -2px rgba(0, 0, 0, 0.07)',
      shadowBadge: '0 4px 12px rgba(234, 102, 42, 0.28)'
    }
  }
};
