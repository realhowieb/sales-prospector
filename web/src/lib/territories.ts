// Mirrors trigger_leads.PRESET_TERRITORIES in the API (tests/test_trigger_leads.py checks they match).
// Built in so the Trigger Leads page starts on a real territory instead of waiting for the API to wake up.
export const TERRITORIES: Record<string, string[]> = {
  "Peninsula (Belmont → Mountain View)": ["Belmont", "San Carlos", "Redwood City", "Menlo Park", "Atherton", "East Palo Alto", "Palo Alto", "Stanford", "Mountain View", "Los Altos", "Los Altos Hills", "Portola Valley", "Woodside"],
  "San Francisco": ["San Francisco"],
  "San Jose / South Bay": ["San Jose", "Santa Clara", "Sunnyvale", "Cupertino", "Campbell", "Milpitas", "Los Gatos", "Saratoga"],
  "East Bay": ["Oakland", "Berkeley", "Emeryville", "Alameda", "San Leandro", "Hayward", "Fremont", "Walnut Creek", "Concord", "Pleasanton", "Dublin", "Livermore", "San Ramon"],
  "Los Angeles": ["Los Angeles", "Santa Monica", "Beverly Hills", "West Hollywood", "Culver City", "Pasadena", "Burbank", "Glendale", "Long Beach"],
  "San Diego": ["San Diego", "La Jolla", "Chula Vista", "Oceanside", "Carlsbad", "Escondido", "El Cajon"],
  "Sacramento": ["Sacramento", "Elk Grove", "Roseville", "Folsom", "Rancho Cordova", "Citrus Heights"],
};

export const TERRITORY_NAMES = Object.keys(TERRITORIES);
