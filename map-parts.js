// 地図の上に置く印の見た目。Google の地図と見本の地図の両方で使う。

const SVG = "http://www.w3.org/2000/svg";
const svgEl = (tag, attributes, ...children) => {
  const node = document.createElementNS(SVG, tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  node.append(...children);
  return node;
};

export function createPin(label, className = "") {
  const pin = document.createElement("div");
  pin.className = `pin ${className}`;
  pin.textContent = label;
  return pin;
}

/** 写真を撮った場所と向き。headings の順に 1, 2 と番号をつけた扇形を出す（地図は北が上の前提） */
export function createCamera(headings) {
  const rays = headings.map((heading, i) =>
    svgEl("g", { transform: `rotate(${heading})`, class: `ray ray-${i + 1}` },
      svgEl("path", { d: "M0 0 -20 -50A54 54 0 0 1 20 -50Z" }),
      svgEl("text", { transform: `translate(0 -36) rotate(${-heading})`, dy: "6" }, String(i + 1))));
  const camera = document.createElement("div");
  camera.className = "camera";
  camera.append(svgEl("svg", { viewBox: "-60 -60 120 120" }, ...rays, svgEl("circle", { r: 6 })));
  return camera;
}
