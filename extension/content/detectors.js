window.detectConstraints = () => {
  const text = document.body.innerText.toLowerCase();

  return {
    cloudflare:
      text.includes("checking your browser") ||
      text.includes("verify you are human") ||
      !!document.querySelector("iframe[src*='challenges.cloudflare.com']"),

    hasAddToCart:
      [...document.querySelectorAll("button, a")]
        .some(el => el.innerText.toLowerCase().includes("add")),

    loginRequired:
      text.includes("login") || text.includes("sign in")
  };
};
