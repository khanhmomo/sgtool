/** Approximate geographic centroids for countries, keyed by lowercase common
    name — used to place events that have no precise coordinates (indoor
    events without course positions). Not exhaustive; unknown names simply
    don't pin. */
const CENTROIDS: Record<string, [number, number]> = {
  // Asia
  "china": [35.9, 104.2], "hong kong": [22.3, 114.2], "taiwan": [23.7, 121.0],
  "vietnam": [14.1, 108.3], "thailand": [15.9, 101.0], "malaysia": [4.2, 102.0],
  "singapore": [1.35, 103.8], "indonesia": [-2.5, 118.0], "philippines": [12.9, 121.8],
  "japan": [36.2, 138.3], "south korea": [36.5, 127.9], "korea": [36.5, 127.9],
  "india": [21.0, 78.0], "cambodia": [12.6, 105.0], "laos": [18.0, 103.7],
  "myanmar": [21.9, 96.0], "nepal": [28.2, 84.7], "mongolia": [46.8, 103.8],
  "united arab emirates": [24.0, 54.0], "uae": [24.0, 54.0], "qatar": [25.3, 51.2],
  "saudi arabia": [24.0, 45.0], "israel": [31.0, 34.9], "turkey": [39.0, 35.2],
  "kazakhstan": [48.0, 68.0],
  // Europe
  "united kingdom": [54.0, -2.0], "uk": [54.0, -2.0], "great britain": [54.0, -2.0],
  "ireland": [53.3, -8.2], "france": [46.6, 2.5], "germany": [51.1, 10.4],
  "spain": [40.2, -3.6], "portugal": [39.6, -8.0], "italy": [42.8, 12.8],
  "switzerland": [46.8, 8.2], "austria": [47.6, 14.1], "netherlands": [52.2, 5.3],
  "belgium": [50.6, 4.6], "denmark": [56.0, 10.0], "sweden": [62.0, 15.0],
  "norway": [64.5, 11.5], "finland": [64.0, 26.0], "poland": [52.0, 19.4],
  "czech republic": [49.8, 15.5], "czechia": [49.8, 15.5], "hungary": [47.2, 19.5],
  "greece": [39.0, 22.0], "croatia": [45.1, 15.5], "romania": [45.9, 25.0],
  "slovakia": [48.7, 19.7], "slovenia": [46.1, 14.9], "estonia": [58.7, 25.0],
  "latvia": [56.9, 24.6], "lithuania": [55.2, 23.9],
  // Americas
  "united states": [39.8, -98.6], "usa": [39.8, -98.6], "united states of america": [39.8, -98.6],
  "us": [39.8, -98.6], "canada": [56.1, -106.3], "mexico": [23.6, -102.5],
  "brazil": [-10.8, -52.9], "argentina": [-35.4, -65.2], "chile": [-31.8, -70.7],
  "colombia": [4.6, -74.1], "peru": [-9.2, -75.0],
  // Oceania & Africa
  "australia": [-25.3, 133.8], "new zealand": [-41.8, 172.8],
  "south africa": [-29.0, 24.7], "morocco": [31.8, -6.0], "egypt": [26.8, 30.8],
  "kenya": [0.2, 37.9],
};

export function countryCentroid(country: string): [number, number] | null {
  const key = country.trim().toLowerCase();
  return CENTROIDS[key] || null;
}
