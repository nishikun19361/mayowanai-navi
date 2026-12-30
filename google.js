// Google Maps Platform とのやりとりだけを担当する。
// 使う API: Maps JavaScript API / Places API (New) / Routes API / Street View Static API

import { createCamera, createPin } from "./map-parts.js";

const MAX_CANDIDATES = 5;
const STATION_RESULTS = 10; // 同じ駅が路線ごとに出るので多めに取る
const STATION_SEARCH_RADIUS_M = 5000;
const CORNER_ZOOM = 18;

let loading;

function loadMaps(apiKey) {
  loading ??= new Promise((resolve, reject) => {
    // キーが無効・制限違反のとき Google が呼ぶ決まりの関数
    window.gm_authFailure = () =>
      window.dispatchEvent(new CustomEvent("maps-auth-failure"));
    window.onMapsLoaded = resolve;
    const script = document.createElement("script");
    script.src = `https://maps.googleapis.com/maps/api/js?${new URLSearchParams({
      key: apiKey, v: "weekly", language: "ja", region: "JP", loading: "async", callback: "onMapsLoaded",
    })}`;
    script.onerror = () => {
      loading = undefined;
      script.remove();
      reject(new Error("Google の地図を読み込めませんでした。電波を確認してください。"));
    };
    document.head.append(script);
  });
  return loading;
}

/** Google の座標は関数で返る型と数値で返る型があるので { lat, lng } にそろえる */
const plain = (p) => ({
  lat: typeof p.lat === "function" ? p.lat() : p.lat,
  lng: typeof p.lng === "function" ? p.lng() : p.lng,
});

export async function createGoogleProvider(apiKey) {
  await loadMaps(apiKey);
  const [
    { Place, SearchNearbyRankPreference }, { Route }, { StreetViewService }, { Map, Polyline }, { AdvancedMarkerElement },
  ] = await Promise.all(
    ["places", "routes", "streetView", "maps", "marker"].map((name) => google.maps.importLibrary(name)),
  );
  const streetView = new StreetViewService();

  return {
    /** 近い順に駅を返す */
    async nearbyStations(center) {
      const { places } = await Place.searchNearby({
        fields: ["displayName", "location"],
        locationRestriction: { center, radius: STATION_SEARCH_RADIUS_M },
        includedPrimaryTypes: ["train_station", "subway_station", "light_rail_station"],
        rankPreference: SearchNearbyRankPreference.DISTANCE,
        maxResultCount: STATION_RESULTS,
        language: "ja",
        region: "jp",
      });
      return places.map((p) => ({ name: p.displayName, location: plain(p.location) }));
    },

    /**
     * 徒歩ルートの地図を作る。corners はカードと同じ順の地点。
     * 返す操作: focus（今の角へ移動）/ setPhoto（写真を撮った場所と向き）/ showAll（全体）/ setPosition（現在地。null なら消す）
     */
    createRouteMap(container, { path, corners }) {
      const map = new Map(container, {
        center: corners[0], zoom: CORNER_ZOOM, mapId: "DEMO_MAP_ID",
        disableDefaultUI: true, zoomControl: true, clickableIcons: false,
      });
      new Polyline({ map, path, strokeColor: "#0b57d0", strokeWeight: 6, strokeOpacity: 0.75 });
      const put = (content, position, zIndex) => new AdvancedMarkerElement({ map, content, position, zIndex });
      const pins = corners.map((corner, i) => {
        const isGoal = i === corners.length - 1;
        const pin = createPin(isGoal ? "目的地" : String(i + 1), isGoal ? "goal" : "");
        put(pin, corner, 2);
        return pin;
      });
      const bounds = new google.maps.LatLngBounds();
      path.forEach((p) => bounds.extend(p));
      let camera;
      let here;

      return {
        setPhoto(photo, headings) {
          if (camera) camera.map = null;
          camera = photo && put(createCamera(headings), photo.position, 1);
        },
        focus(index) {
          pins.forEach((pin, i) => pin.classList.toggle("current", i === index));
          map.setCenter(corners[index]);
          map.setZoom(CORNER_ZOOM);
        },
        showAll: () => map.fitBounds(bounds, 40),
        setPosition(position) {
          if (here) here.map = position ? map : null;
          if (!position) return;
          const point = { lat: position.lat, lng: position.lng };
          here ??= put(createPin("", "here"), point, 3);
          here.position = point;
        },
      };
    },

    /** 名前から場所の候補を探す */
    async searchPlaces(text) {
      const { places } = await Place.searchByText({
        textQuery: text,
        fields: ["displayName", "formattedAddress", "location"],
        language: "ja",
        region: "jp",
        maxResultCount: MAX_CANDIDATES,
      });
      return places.map((p) => ({
        name: p.displayName,
        address: p.formattedAddress,
        location: plain(p.location),
      }));
    },

    async walkingRoute(origin, destination) {
      const { routes } = await Route.computeRoutes({
        origin,
        destination,
        travelMode: "WALKING",
        language: "ja",
        region: "jp",
        fields: ["path", "legs", "distanceMeters", "durationMillis", "warnings"],
      });
      const route = routes?.[0];
      if (!route) return null;
      return {
        distance: route.distanceMeters,
        minutes: Math.max(1, Math.round(route.durationMillis / 60000)),
        warnings: route.warnings ?? [],
        steps: route.legs.flatMap((leg) => leg.steps).map((s) => ({
          path: (s.path ?? []).map(plain),
          distanceMeters: s.distanceMeters,
          maneuver: s.maneuver,
          instructions: s.instructions,
        })),
      };
    },

    /** 一番近い、Google 公式の屋外写真の情報。無ければ null */
    async findPhoto(point) {
      try {
        const { data } = await streetView.getPanorama({
          location: point, radius: 40, preference: "nearest", sources: ["outdoor", "google"],
        });
        return {
          pano: data.location.pano,
          position: plain(data.location.latLng),
          date: data.imageDate,
          copyright: data.copyright,
        };
      } catch (error) {
        if (error.code === "ZERO_RESULTS") return null;
        throw error;
      }
    },

    photoUrl: (photo, heading) =>
      `https://maps.googleapis.com/maps/api/streetview?${new URLSearchParams({
        size: "640x400", pano: photo.pano, heading: Math.round(heading), fov: 90,
        return_error_code: true, key: apiKey,
      })}`,
  };
}
