// Google の代わりをする偽データ。index.html?demo=1 で使う（キー不要・通信なし・架空の道）。

import { fakeTransitResponse } from "./fake-transit.js";
import { createCamera, createPin } from "../map-parts.js";

const BASE ={ lat: 35.7, lng: 139.77 };
const at = (x, y) => ({
  lat: BASE.lat + y / 111195,
  lng: BASE.lng + x / (111195 * Math.cos((BASE.lat * Math.PI) / 180)),
});

const compass = (heading) => ["北", "東", "南", "西"][Math.round(heading / 90) % 4];

/** 見本の地図。北が上の平面に、道と印を描くだけ */
function createRouteMap(container, { path, corners }) {
  const SIZE_M = 420;
  const origin = at(-120, -40);
  const project = (p) => ({
    x: ((p.lng - origin.lng) / (at(SIZE_M - 120, 0).lng - origin.lng)) * 100,
    y: 100 - ((p.lat - origin.lat) / (at(0, SIZE_M - 40).lat - origin.lat)) * 100,
  });
  container.innerHTML = `<svg viewBox="0 0 100 100" preserveAspectRatio="none" style="position:absolute;width:100%;height:100%"><polyline points="${path.map((p) => `${project(p).x},${project(p).y}`).join(" ")}" fill="none" stroke="#0b57d0" stroke-width="5" vector-effect="non-scaling-stroke"/></svg>`;
  const place = (node, p) => {
    const { x, y } = project(p);
    const holder = document.createElement("div");
    holder.style.cssText = `position:absolute;left:${x}%;top:${y}%;transform:translate(-50%,-100%)`;
    holder.append(node);
    container.append(holder);
    return holder;
  };
  const pins = corners.map((corner, i) => {
    const isGoal = i === corners.length - 1;
    const pin = createPin(isGoal ? "目的地" : String(i + 1), isGoal ? "goal" : "");
    place(pin, corner);
    return pin;
  });
  let camera;
  let here;
  return {
    setPhoto(photo, headings) {
      camera?.remove();
      camera = photo && place(createCamera(headings), photo.position);
    },
    focus(index) {
      pins.forEach((pin, i) => pin.classList.toggle("current", i === index));
    },
    showAll() {},
    setPosition(position) {
      here?.remove();
      here = position && place(createPin("", "here"), position);
    },
  };
}

export const createFakeProvider = () => ({
  createRouteMap,
  transitRoutes: async () => fakeTransitResponse,
  nearbyStations: async () => [{ name: "見本駅" }, { name: "見本駅" }, { name: "となり駅" }],
  async searchPlaces(text) {
    if (text.includes("存在しない")) return [];
    return [
      { name: `${text}（見本）`, address: "見本県見本市 1-1", location: at(150, 330) },
      { name: `${text} 別館（見本）`, address: "見本県見本市 9-9", location: at(150, 330) },
    ];
  },
  async walkingRoute() {
    return {
      distance: 460,
      minutes: 6,
      warnings: ["見本の警告: 歩道が無い場所があるかもしれません。"],
      steps: [
        { path: [at(0, 0), at(0, 60), at(0, 120)], distanceMeters: 120, maneuver: "DEPART", instructions: "北へ進む" },
        { path: [at(0, 120), at(0, 180)], distanceMeters: 60, maneuver: "STRAIGHT", instructions: "階段を上る" },
        { path: [at(0, 180), at(150, 180)], distanceMeters: 150, maneuver: "TURN_RIGHT", instructions: "右折する" },
        { path: [at(150, 180), at(150, 310)], distanceMeters: 130, maneuver: "TURN_LEFT", instructions: "左折する" },
      ],
    };
  },
  async findPhoto(point) {
    const isLastCorner = Math.abs(point.lng - at(150, 180).lng) < 1e-6 && Math.abs(point.lat - at(150, 180).lat) < 1e-6;
    if (isLastCorner) return null; // 写真が無い場所の見え方も確かめる
    return { pano: "fake", position: point, date: point.lat === BASE.lat ? "2019-05" : "2026-04", copyright: "見本画像" };
  },
  photoUrl: (_photo, heading) =>
    `data:image/svg+xml,${encodeURIComponent(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 400"><rect width="640" height="400" fill="#b9d4e6"/><path d="M0 400 260 210h120l260 190z" fill="#777"/><path d="M0 90 260 200v15L0 400zM640 60 380 200v15l260 185z" fill="#c9b79c"/><text x="320" y="110" font-size="44" text-anchor="middle" fill="#234">見本（${compass(heading)}向き）</text></svg>`,
    )}`,
});
