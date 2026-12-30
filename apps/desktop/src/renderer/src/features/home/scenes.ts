import type { Scene } from "./scene";

/** Bundled photo URLs by path. Vite emits each file with a hashed name next to the app; nothing is fetched remotely. */
const urls = import.meta.glob<string>("../../assets/scenes/*.avif", { eager: true, query: "?url", import: "default" });

function urlOf(file: string): string {
  return urls[`../../assets/scenes/${file}`] ?? "";
}

type Entry = Omit<Scene, "url" | "id">;

/**
 * The Home photos, three per time-of-day slot. Credits mirror assets/scenes/LICENSES.md.
 * `ink` is the text color the top of the photo carries best, and `scrim` how much of a wash it still needs there.
 */
const ENTRIES: Entry[] = [
  { slot: "dawn", file: "dawn-golden-summit.avif", focal: "50% 40%", scrim: 0.06, ink: "black", footInk: "white", credit: "THLT LCX", place: "A summit at sunrise", sourceUrl: "https://unsplash.com/photos/snow-capped-mountain-peaks-glow-at-sunrise-bA3sCn4b0Kg" },
  { slot: "dawn", file: "dawn-valley-fog.avif", focal: "50% 60%", scrim: 0.26, ink: "black", footInk: "white", credit: "Adrian Mag", place: "Hills above the fog", sourceUrl: "https://unsplash.com/photos/a-view-of-a-mountain-range-covered-in-clouds-S7gC_Yea-sU" },
  { slot: "dawn", file: "dawn-above-the-clouds.avif", focal: "60% 40%", scrim: 0.06, ink: "black", footInk: "white", credit: "Fabian Bächli", place: "Peaks above the clouds", sourceUrl: "https://unsplash.com/photos/misty-mountain-peaks-at-dawn-with-soft-clouds-jQAe44MEIXU" },
  { slot: "day", file: "day-sailboat.avif", focal: "33% 60%", scrim: 0.16, ink: "white", footInk: "white", credit: "Clay Banks", place: "A sailboat at sea", sourceUrl: "https://unsplash.com/photos/a-sailboat-in-the-middle-of-the-ocean-B-7sTUA2RFY" },
  { slot: "day", file: "day-lone-tree.avif", focal: "50% 60%", scrim: 0, ink: "black", footInk: "black", credit: "Sung Jin Cho", place: "A tree in the snow", sourceUrl: "https://unsplash.com/photos/a-lone-tree-stands-alone-in-a-snowy-field-HxCLaUP2Itk" },
  { slot: "day", file: "day-rippled-sand.avif", focal: "50% 60%", scrim: 0.06, ink: "black", footInk: "white", credit: "Carlos", place: "Sand dunes", sourceUrl: "https://unsplash.com/photos/sand-dunes-stretch-out-under-a-clear-blue-sky-Rv1LJjUFvE0" },
  { slot: "dusk", file: "dusk-violet-sea.avif", focal: "50% 60%", scrim: 0.2, ink: "black", footInk: "white", credit: "Sebastiano Piazzi", place: "A violet sea", sourceUrl: "https://unsplash.com/photos/a-body-of-water-with-a-cloudy-sky-above-it-UjLCHOsMwSY" },
  { slot: "dusk", file: "dusk-layered-peaks.avif", focal: "50% 60%", scrim: 0.12, ink: "black", footInk: "white", credit: "Ahmet Yüksek", place: "Mountains at sunset", sourceUrl: "https://unsplash.com/photos/layered-mountain-peaks-at-sunset-with-orange-sky-zSiqe6j9Aao" },
  { slot: "dusk", file: "dusk-still-islands.avif", focal: "50% 60%", scrim: 0.46, ink: "white", footInk: "white", credit: "Kristaps Ungurs", place: "Islands at sunset", sourceUrl: "https://unsplash.com/photos/silhouette-of-islands-on-calm-ocean-at-sunset-x8Oro9-tG64" },
  { slot: "night", file: "night-lake-stars.avif", focal: "50% 60%", scrim: 0.04, ink: "white", footInk: "white", credit: "Nadine Marfurt", place: "A lake under the stars", sourceUrl: "https://unsplash.com/photos/starry-night-sky-reflected-in-a-calm-lake-rBHDjvgld5c" },
  { slot: "night", file: "night-blue-summit.avif", focal: "50% 60%", scrim: 0.04, ink: "white", footInk: "white", credit: "Ahmet Yüksek", place: "A summit at night", sourceUrl: "https://unsplash.com/photos/snowy-mountains-under-a-starry-night-sky-1E3gWJFOXms" },
  { slot: "night", file: "night-milky-way.avif", focal: "50% 50%", scrim: 0.08, ink: "white", footInk: "white", credit: "Venti Views", place: "The Milky Way", sourceUrl: "https://unsplash.com/photos/milky-way-shines-over-mountain-peaks-qNXhVgRfU0E" },
];

export const SCENES: readonly Scene[] = ENTRIES.map((e) => ({ ...e, id: e.file.replace(/\.avif$/, ""), url: urlOf(e.file) }));
