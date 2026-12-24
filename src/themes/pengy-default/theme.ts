import type { Theme } from '../types';

export const theme: Theme = {
  id: 'pengy-default',
  brand: { appName: 'Mempengy Work', shortName: 'Mempengy', codeName: 'Mempengy Code', persona: 'Pengy' },
  colors: {
    members: ['#7c3aed', '#e8590c', '#0ca678', '#1c3d8c', '#d6336c', '#f08c00', '#1098ad', '#5c940d'],
    status: { done: '#1d9e75', waiting: '#ef9f27', blocked: '#e24b4a' },
    cursor: { accent: '#d97757', label: '#111', onLabel: '#fff', shadow: 'rgba(0,0,0,0.4)', labelShadow: 'rgba(0,0,0,0.25)' },
    pin: { fill: '#c4520f', ink: '#ffffff' },
    signInText: '#222'
  }
};
