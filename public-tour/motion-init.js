(function () {
      var d = document.documentElement, calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
      d.classList.add("js", calm ? "calm" : "motion");
      try { if (!calm && !sessionStorage.getItem("rumazi.intro")) { d.classList.add("intro-on"); sessionStorage.setItem("rumazi.intro", "1"); } } catch (e) {}
    })();
