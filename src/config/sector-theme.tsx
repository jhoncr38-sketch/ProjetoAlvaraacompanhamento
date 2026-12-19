import { HardHat, RadioTower, Scale, ShoppingBasket, Stethoscope, Store, Truck, Utensils } from 'lucide-react'
import type { ComponentType } from 'react'
import { SolidFactoryIcon, SolidPawIcon } from '@/components/ui/SolidIcons'
import type { SectorColor, SectorIcon } from '@/domain/types'

/** Classes estáticas por cor de setor (o Tailwind precisa enxergar os nomes completos). */
export interface SectorTheme {
  button: string
  text: string
  soft: string
  ring: string
  banner: string
  /** Fundo do quadrado do ícone no banner do card. */
  circle: string
}

export const SECTOR_THEMES: Record<SectorColor, SectorTheme> = {
  orange: {
    button: 'bg-sector-orange hover:bg-[#dc5c12]',
    text: 'text-sector-orange',
    soft: 'bg-[#fdebdc]',
    ring: 'ring-[#f0a477]',
    banner: 'bg-[#e8620f]',
    circle: 'bg-[#ea5a0b]/95',
  },
  green: {
    button: 'bg-sector-green hover:bg-[#0f8a4f]',
    text: 'text-sector-green',
    soft: 'bg-[#dcf3e8]',
    ring: 'ring-[#7fcca6]',
    banner: 'bg-[#16a083]',
    circle: 'bg-[#1cb48b]/90',
  },
  purple: {
    button: 'bg-sector-purple hover:bg-[#634596]',
    text: 'text-sector-purple',
    soft: 'bg-[#ece5f7]',
    ring: 'ring-[#b39ddb]',
    banner: 'bg-[#563996]',
    circle: 'bg-[#5d3ea0]/95',
  },
  blue: {
    button: 'bg-sector-blue hover:bg-[#0f5ec0]',
    text: 'text-sector-blue',
    soft: 'bg-[#dfeafc]',
    ring: 'ring-[#8db6ef]',
    banner: 'bg-[#1c5fc6]',
    circle: 'bg-[#1a6ae0]/95',
  },
  pink: {
    button: 'bg-sector-pink hover:bg-[#d81b6e]',
    text: 'text-sector-pink',
    soft: 'bg-[#fde2ee]',
    ring: 'ring-[#f490bd]',
    banner: 'bg-[#f04a95]',
    circle: 'bg-[#ec2a85]/95',
  },
  amber: {
    button: 'bg-sector-amber hover:bg-[#bd7703]',
    text: 'text-sector-amber',
    soft: 'bg-[#fdf1d6]',
    ring: 'ring-[#f1c35f]',
    banner: 'bg-[#d98a04]',
    circle: 'bg-[#e0920a]/95',
  },
  lime: {
    button: 'bg-sector-lime hover:bg-[#4f820e]',
    text: 'text-sector-lime',
    soft: 'bg-[#e8f3d6]',
    ring: 'ring-[#a9d16b]',
    banner: 'bg-[#4f8a10]',
    circle: 'bg-[#5f9a12]/95',
  },
  indigo: {
    button: 'bg-sector-indigo hover:bg-[#3f37b0]',
    text: 'text-sector-indigo',
    soft: 'bg-[#e6e5fa]',
    ring: 'ring-[#a5a0ec]',
    banner: 'bg-[#3f37b0]',
    circle: 'bg-[#4f46c8]/95',
  },
  cyan: {
    button: 'bg-sector-cyan hover:bg-[#077a96]',
    text: 'text-sector-cyan',
    soft: 'bg-[#d9f1f7]',
    ring: 'ring-[#78c9dd]',
    banner: 'bg-[#0a7f9c]',
    circle: 'bg-[#0891b2]/95',
  },
  slate: {
    button: 'bg-slate-600 hover:bg-slate-700',
    text: 'text-slate-600',
    soft: 'bg-slate-100',
    ring: 'ring-slate-300',
    banner: 'bg-slate-600',
    circle: 'bg-slate-700/95',
  },
}

export type SectorIconComponent = ComponentType<{ className?: string; strokeWidth?: number }>

export const SECTOR_ICONS: Record<SectorIcon, SectorIconComponent> = {
  utensils: Utensils,
  stethoscope: Stethoscope,
  scale: Scale,
  factory: SolidFactoryIcon,
  paw: SolidPawIcon,
  hardhat: HardHat,
  basket: ShoppingBasket,
  truck: Truck,
  tower: RadioTower,
  store: Store,
}

export function sectorTheme(color: SectorColor | undefined): SectorTheme {
  return SECTOR_THEMES[color ?? 'slate']
}
