// Google Maps Platform とのやりとりだけを担当する。
// 使う API: Maps JavaScript API / Places API (New) / Routes API / Street View Static API

const MAX_CANDIDATES = 5;
const START_SEARCH_RADIUS_M = 3000;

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
  const [{ Place }, { Route }, { StreetViewService }] = await Promise.all([
    google.maps.importLibrary("places"),
    google.maps.importLibrary("routes"),
    google.maps.importLibrary("streetView"),
  ]);
  const streetView = new StreetViewService();

  return {
    /** 名前から場所の候補を探す。near を渡すとその周辺を優先する */
    async searchPlaces(text, near) {
      const { places } = await Place.searchByText({
        textQuery: text,
        fields: ["displayName", "formattedAddress", "location"],
        language: "ja",
        region: "jp",
        maxResultCount: MAX_CANDIDATES,
        ...(near && { locationBias: { center: near, radius: START_SEARCH_RADIUS_M } }),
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
