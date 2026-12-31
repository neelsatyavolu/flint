// Show the newest release number; the static text stays if GitHub can't be reached.
fetch("https://api.github.com/repos/neelsatyavolu/penfold/releases/latest")
  .then((r) => (r.ok ? r.json() : null))
  .then((rel) => {
    const v = rel && typeof rel.tag_name === "string" ? rel.tag_name.replace(/^v/, "") : "";
    if (/^\d+\.\d+\.\d+$/.test(v)) document.querySelectorAll("[data-version]").forEach((el) => { el.textContent = "Version " + v; });
  })
  .catch(() => {});

/* Blocks below the first screen rise into place once, the first time they are reached.
   Only this script hides them, so without it, or with Reduce Motion, everything is visible. */
function startRise() {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches || !("IntersectionObserver" in window)) return;
  const easing = getComputedStyle(document.documentElement).getPropertyValue("--ease").trim() || "ease-out";
  const show = (el) => { reach.unobserve(el); el.classList.remove("below"); };
  const reach = new IntersectionObserver((entries) => {
    entries.filter((e) => e.isIntersecting || e.boundingClientRect.top < 0).forEach((e, i) => {
      show(e.target);
      if (!e.isIntersecting) return; // already scrolled past
      e.target.animate({ opacity: [0, 1], translate: ["0 28px", "0 0"] }, { duration: 600, delay: i * 60, easing, fill: "backwards" });
    });
  }, { rootMargin: "0px 0px -8% 0px" });
  document.querySelectorAll(".part .wrap > *").forEach((el) => {
    if (el.getBoundingClientRect().top < innerHeight) return;
    el.classList.add("below");
    reach.observe(el);
  });
  // Tabbing into a block shows it at once.
  document.addEventListener("focusin", (e) => {
    const el = e.target.closest(".below");
    if (el) show(el);
  });
}
startRise();
