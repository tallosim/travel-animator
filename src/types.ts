export type Mode = 'plane' | 'train' | 'car' | 'bus' | 'ferry' | 'hike';

export interface Place {
  name: string;
  /** ISO 3166-1 alpha-2, upper case; '' when unknown. */
  cc: string;
  lat: number;
  lon: number;
  region?: string;
  /** The closest larger town, to tell villages of the same name apart. Only in search results. */
  near?: string;
  kind: 'city' | 'airport' | 'park' | 'custom';
  /** IATA code, airports only. */
  code?: string;
}

export interface CustomPlace extends Place {
  id: string;
  kind: 'custom';
}

export interface Stop {
  id: string;
  place: Place;
  /** How this stop is reached from the one before it. Ignored on the first stop. */
  mode: Mode;
  /** Text shown in the video instead of the place name. */
  label?: string;
  /** Shapes the route but is not announced or counted. */
  via?: boolean;
}

export type Aspect = '16:9' | '1:1' | '4:5' | '9:16';

export interface Look {
  aspect: Aspect;
  speed: number;
  /** Seconds spent at each stop. */
  hold: number;
  units: 'km' | 'mi';
  /** Colour of the route, as #rrggbb. */
  color: string;
  /** Colour of highlighted countries. */
  countryColor: string;
  vehicleSize: number;
  /** 'blue': brightened for the map; 'satellite': as in the source images. */
  water: 'blue' | 'satellite';
  /** Start with a title over the globe. An empty title means the trip's name. */
  opening: boolean;
  title: string;
  subtitle: string;
  /** Seconds the title stays before the camera zooms to the first stop. */
  openingTime: number;
  highlight: boolean;
  countryNames: boolean;
  counter: boolean;
  summary: boolean;
  /** Show the site's watermark, if this build has one (VITE_WATERMARK). */
  watermark: boolean;
}

export interface Trip {
  id: string;
  name: string;
  updated: number;
  stops: Stop[];
  look: Look;
}
