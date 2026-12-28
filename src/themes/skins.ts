export type SkinId =
  | 'daylight'
  | 'warm-studio'
  | 'mint-breeze'
  | 'classic-ff'
  | 'dusk-slate';

export interface SkinDefinition {
  id: SkinId;
  nameHe: string;
  nameEn: string;
  swatchBg: string;
  swatchCard: string;
  swatchAccent: string;
}

export const SKINS: SkinDefinition[] = [
  {
    id: 'daylight',
    nameHe: 'מודרני בהיר',
    nameEn: 'Modern Daylight',
    swatchBg: '#f4f6fb',
    swatchCard: '#ffffff',
    swatchAccent: '#4f46e5',
  },
  {
    id: 'warm-studio',
    nameHe: 'קרם אולפן',
    nameEn: 'Warm Studio',
    swatchBg: '#f8f3eb',
    swatchCard: '#fffdf9',
    swatchAccent: '#d97706',
  },
  {
    id: 'mint-breeze',
    nameHe: 'מנטה אוורירי',
    nameEn: 'Mint Breeze',
    swatchBg: '#eef8f5',
    swatchCard: '#ffffff',
    swatchAccent: '#0d9488',
  },
  {
    id: 'classic-ff',
    nameHe: 'קלאסי Factory',
    nameEn: 'Classic Factory',
    swatchBg: '#e9eff6',
    swatchCard: '#ffffff',
    swatchAccent: '#0284c7',
  },
  {
    id: 'dusk-slate',
    nameHe: 'צפחה מאוזן',
    nameEn: 'Balanced Dusk',
    swatchBg: '#1f283a',
    swatchCard: '#283349',
    swatchAccent: '#38bdf8',
  },
];
