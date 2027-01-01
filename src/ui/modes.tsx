import { Bus, Car, Footprints, Plane, Ship, TrainFront, type LucideIcon } from 'lucide-react';
import type { Mode } from '../types';

export const MODES: { id: Mode; label: string; Icon: LucideIcon }[] = [
  { id: 'plane', label: 'Plane', Icon: Plane }, { id: 'train', label: 'Train', Icon: TrainFront }, { id: 'car', label: 'Car', Icon: Car },
  { id: 'bus', label: 'Bus', Icon: Bus }, { id: 'ferry', label: 'Ferry', Icon: Ship }, { id: 'hike', label: 'Hike', Icon: Footprints },
];
export const Flag = ({ cc }: { cc: string }) =>
  cc ? <img className="flag" src={`${import.meta.env.BASE_URL}flags/${cc.toLowerCase()}.svg`} alt={cc} onError={(e) => { e.currentTarget.style.visibility = 'hidden'; }} /> : <span className="flag empty" />;
