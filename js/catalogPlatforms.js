import { findLocalByTmdb, getStreamableCatalog } from "./tmdb.js";
import { isReleasedTitle } from "./release.js";

export const STREAMING_PLATFORMS = [
  {
    id: "netflix",
    name: "Netflix",
    color: "#e50914",
    keys: [
      "tv:66732", "tv:70523", "tv:93405", "tv:71446", "tv:119051", "tv:71912",
      "tv:42009", "tv:94605", "tv:110316", "tv:136283", "tv:69740", "tv:67744",
      "tv:63351", "tv:60574", "tv:91239", "tv:65494", "tv:154385", "tv:94028",
      "tv:241259", "tv:249042", "tv:1396", "tv:60059", "tv:61374", "tv:77169",
      "movie:661374", "movie:492188", "movie:398978", "movie:508965", "movie:579974",
      "tv:108545", "tv:87739", "tv:96677", "tv:236235", "tv:105248", "tv:91997",
      "tv:75208", "tv:207332", "tv:207347", "tv:207784", "tv:75214"
    ]
  },
  {
    id: "prime",
    name: "Amazon Prime Video",
    color: "#00a8e1",
    keys: [
      "tv:76479", "tv:106379", "tv:108978", "tv:95557", "tv:70796", "tv:67070",
      "tv:84773", "tv:94664", "tv:101352", "tv:84105", "tv:63639", "tv:71915",
      "tv:86248", "tv:71914", "tv:205715", "tv:118642", "movie:930564", "movie:502033",
      "movie:334541", "movie:964980", "movie:359410", "movie:843527", "movie:545611", "movie:698948"
    ]
  },
  {
    id: "disney",
    name: "Disney+",
    color: "#3b82f6",
    keys: [
      "tv:82856", "tv:83867", "tv:84958", "tv:85271", "tv:114461", "tv:92749",
      "tv:138502", "movie:299534", "movie:299536", "movie:19995", "movie:76600",
      "movie:1022789", "movie:150540", "movie:508947", "movie:508442", "movie:508943",
      "movie:568124", "movie:354912", "movie:1108427", "movie:109445", "tv:456",
      "tv:40075", "tv:82728", "movie:533535", "movie:447365", "movie:8587"
    ]
  },
  {
    id: "apple",
    name: "Apple TV+",
    color: "#d4d4d8",
    keys: [
      "tv:95396", "tv:97546", "tv:93740", "tv:125988", "tv:95480", "tv:87917",
      "tv:90282", "tv:110382", "tv:136311", "tv:196322", "tv:156933", "tv:199318",
      "tv:155537", "tv:46518", "movie:466420", "movie:776503", "movie:877817",
      "movie:726759", "movie:753342", "tv:157367", "tv:198102", "movie:950396",
      "tv:202411", "tv:218961", "tv:87784"
    ]
  },
  {
    id: "hulu",
    name: "Hulu",
    color: "#1ce783",
    keys: [
      "tv:136315", "tv:126308", "tv:107113", "tv:69478", "tv:60622", "tv:125935",
      "tv:95215", "tv:89905", "tv:83631", "tv:65495", "movie:766507", "movie:587792",
      "movie:792307", "movie:787752", "tv:48891", "tv:32726", "tv:615",
      "tv:110695", "tv:122066", "tv:90257", "tv:97645", "tv:93812", "movie:945961"
    ]
  },
  {
    id: "max",
    name: "HBO Max",
    color: "#a855f7",
    keys: [
      "tv:76331", "tv:100088", "tv:94997", "tv:1399", "tv:111803", "tv:85552",
      "tv:87108", "tv:46648", "tv:1398", "tv:1438", "tv:4613", "tv:73107",
      "tv:124101", "tv:194764", "tv:90228", "movie:438631", "movie:693134",
      "movie:414906", "movie:346698", "movie:1233413", "movie:155", "movie:27205",
      "movie:496243", "movie:129", "movie:76341", "movie:786892", "tv:115004"
    ]
  },
  {
    id: "paramount",
    name: "Paramount+",
    color: "#2563eb",
    keys: [
      "tv:73586", "tv:118357", "tv:157744", "tv:153312", "tv:113962", "tv:97951",
      "tv:103516", "tv:52814", "tv:86848", "tv:1405", "movie:361743", "movie:744",
      "movie:575264", "movie:447332", "movie:98", "movie:558449", "movie:698687",
      "movie:939243", "movie:157336", "movie:329865", "movie:106646", "movie:493529"
    ]
  },
  {
    id: "crunchyroll",
    name: "Crunchyroll",
    color: "#f47521",
    keys: [
      "tv:1429", "tv:95479", "tv:85937", "movie:1311031", "tv:114410", "movie:1218925",
      "tv:127532", "tv:209867", "tv:240411", "tv:37854", "tv:46260", "tv:31910",
      "tv:30984", "tv:62715", "tv:13916", "tv:31911", "tv:46298", "tv:88803",
      "tv:120089", "tv:65930", "tv:63926", "tv:67075", "tv:31724", "tv:42509",
      "tv:890", "tv:30981", "tv:30991", "tv:1063", "tv:220542", "tv:45790",
      "tv:86031", "tv:117465", "tv:207468", "tv:131041", "tv:60863", "tv:83121",
      "tv:61663", "tv:72636", "tv:65249", "tv:61459", "tv:43865", "tv:83100",
      "tv:203737", "tv:117933", "tv:21729", "tv:83097", "tv:88046", "tv:72517",
      "tv:123249", "tv:82739", "tv:110070", "tv:85991", "tv:208891", "tv:26867",
      "tv:97525", "tv:100565", "tv:45782", "tv:82684", "tv:105009", "tv:57041",
      "tv:35935", "tv:27660", "tv:56568", "tv:68129", "tv:1087", "tv:42705",
      "tv:46437", "tv:123542", "tv:256721", "tv:204635", "tv:119495", "tv:62104",
      "tv:61223", "tv:42671", "tv:99779", "movie:372058", "movie:378064",
      "movie:1333100", "movie:505262"
    ]
  }
];

export const ANIME_KEYS = [
  "tv:1429", "tv:95479", "tv:85937", "movie:1311031", "tv:114410", "movie:1218925",
  "tv:127532", "tv:209867", "tv:240411", "tv:37854", "tv:46260", "tv:31910",
  "tv:30984", "tv:62715", "tv:13916", "tv:31911", "tv:37863", "tv:46298",
  "tv:88803", "tv:120089", "tv:65930", "movie:505262", "movie:1333100",
  "tv:63926", "tv:67075", "tv:31724", "tv:42509", "tv:890", "tv:30981",
  "tv:30991", "tv:1063", "tv:220542", "tv:45790", "tv:86031", "tv:117465",
  "tv:207468", "tv:131041", "tv:60863", "tv:83121", "tv:61663", "tv:75214",
  "tv:72636", "tv:91997", "tv:105248", "tv:65249", "tv:61459", "tv:43865",
  "tv:83100", "tv:203737", "tv:117933", "tv:21729", "tv:83097", "tv:88046",
  "tv:72517", "tv:123249", "tv:82739", "tv:110070", "tv:85991", "tv:208891",
  "tv:75208", "tv:207784", "tv:26867", "tv:97525", "tv:100565", "tv:45782",
  "tv:82684", "tv:105009", "tv:57041", "tv:35935", "tv:27660", "tv:56568",
  "tv:68129", "tv:1087", "tv:42705", "tv:46437", "tv:123542", "tv:207332",
  "tv:207347", "tv:256721", "tv:204635", "tv:119495", "tv:62104", "tv:61223",
  "tv:42671", "tv:99779", "movie:129", "movie:372058", "movie:378064",
  "movie:149", "movie:4935", "movie:128", "movie:8392", "movie:16859",
  "movie:12477", "movie:13398", "tv:60572"
];

export const ANIME_KEY_SET = new Set(ANIME_KEYS);

export function isAnimeTitle(item) {
  return Boolean(item && ANIME_KEY_SET.has(`${item.type}:${item.tmdbId}`));
}

export function getAnimeTitles() {
  return ANIME_KEYS
    .map((key) => {
      const [type, tmdbId] = key.split(":");
      return findLocalByTmdb(type, tmdbId);
    })
    .filter((item) => item && isReleasedTitle(item));
}

const PLATFORM_GENRE_AFFINITY = {
  netflix: ["Thriller", "Crime", "Drama", "Mystery"],
  prime: ["Action", "Thriller", "Adventure", "Drama"],
  disney: ["Animation", "Family", "Adventure", "Fantasy"],
  apple: ["Science Fiction", "Sci-Fi", "Drama", "Mystery"],
  hulu: ["Comedy", "Drama", "Crime", "Mystery"],
  max: ["Drama", "Crime", "Fantasy", "Science Fiction"],
  paramount: ["Action", "Adventure", "Crime", "Science Fiction"],
  crunchyroll: ["Animation", "Action", "Fantasy", "Adventure"]
};

export function getTitlesForPlatform(platformId) {
  const platform = STREAMING_PLATFORMS.find((p) => p.id === platformId) || STREAMING_PLATFORMS[0];
  const curated = platform.keys
    .map((key) => {
      const [type, tmdbId] = key.split(":");
      return findLocalByTmdb(type, tmdbId);
    })
    .filter((item) => item && isReleasedTitle(item));

  const targetCount = 48;
  if (curated.length >= targetCount) return curated;

  const seen = new Set(curated.map((it) => `${it.type}:${it.tmdbId}`));
  const preferred = new Set(PLATFORM_GENRE_AFFINITY[platform.id] || []);
  const extras = getStreamableCatalog()
    .filter((item) => {
      if (!item.poster || (item.rating || 0) < 7.0) return false;
      const key = `${item.type}:${item.tmdbId}`;
      if (seen.has(key)) return false;
      const genres = item.genres || [];
      return genres.some((g) => preferred.has(g));
    })
    .sort((a, b) => (b.popular ? 1 : 0) - (a.popular ? 1 : 0) || (b.rating || 0) - (a.rating || 0));

  for (const item of extras) {
    curated.push(item);
    if (curated.length >= targetCount) break;
  }
  return curated;
}
