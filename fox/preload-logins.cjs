const { ipcRenderer } = require("electron");

// Squelch's password manager, running beside each web page (not inside it, so the page can't read it).
// It notices login and sign-up forms and, when you send one, tells Squelch what was typed so Squelch can
// offer to save it. Filling is done separately by Squelch, only when you ask.
(() => {
  if (!/^https?:$/u.test(location.protocol) || window.top !== window) return;

  const NEW_HINT = /new|confirm|repeat|retype|again|signup|sign-up|register|create/iu;
  const USER_HINT = /user|email|e-mail|login|account|phone|mobile|identifier|member/iu;
  const TEXT_TYPES = new Set(["text", "email", "tel", ""]);

  const visible = element => {
    if (!element.isConnected || element.disabled) return false;
    const style = getComputedStyle(element);
    const rect = element.getBoundingClientRect();
    return style.display !== "none" && style.visibility !== "hidden" && Number(style.opacity) !== 0 && rect.width > 0 && rect.height > 0;
  };
  const describe = element => `${element.name} ${element.id} ${element.autocomplete} ${element.getAttribute("aria-label") ?? ""} ${element.placeholder ?? ""}`;
  const isNewField = element => /new-password/u.test(element.autocomplete) || NEW_HINT.test(describe(element));
  const isTextField = element => element instanceof HTMLInputElement && TEXT_TYPES.has(element.type) && !element.readOnly;
  const passwordFields = (scope = document) => [...scope.querySelectorAll('input[type="password"]')];

  function usernameFor(field) {
    const scope = field.form ?? document;
    const before = [...scope.querySelectorAll("input")].filter(element =>
      isTextField(element) && element.value.trim() && (element.compareDocumentPosition(field) & Node.DOCUMENT_POSITION_FOLLOWING));
    const pick = before.find(element => /username|email/u.test(element.autocomplete)) ??
      before.findLast(element => element.type === "email" || USER_HINT.test(describe(element))) ?? before.at(-1);
    return pick?.value.trim().slice(0, 256) ?? "";
  }

  // What was typed into the form holding `field`: the new password on sign-up or change forms.
  function capture(field) {
    const scope = field.form ?? document;
    const filled = passwordFields(scope).filter(element => element.value);
    if (!filled.length) return null;
    const marked = filled.filter(isNewField);
    let password;
    let isNew = false;
    if (marked.length) {
      password = marked.at(-1).value;
      isNew = true;
    } else if (filled.length >= 2 && filled.at(-1).value === filled.at(-2).value) {
      password = filled.at(-1).value;
      isNew = true;
    } else {
      password = filled[0].value;
    }
    if (password.length > 4096) return null;
    return { username: usernameFor(filled[0]) || lastUsername, password, isNew };
  }

  // Sign-in split over two steps (email first, password next) keeps the email from step one.
  let lastUsername = "";
  function rememberUsername(scope) {
    if (passwordFields(scope).some(visible)) return;
    const field = [...scope.querySelectorAll("input")].find(element =>
      isTextField(element) && element.value.trim() && (element.type === "email" || USER_HINT.test(describe(element))));
    if (!field) return;
    lastUsername = field.value.trim().slice(0, 256);
    ipcRenderer.send("fox:logins:username", lastUsername);
  }

  let lastSent = "";
  function attempt(scope) {
    const field = passwordFields(scope).find(element => element.value) ?? passwordFields().find(element => element.value);
    if (!field) {
      rememberUsername(scope);
      return;
    }
    const found = capture(field);
    if (!found) return;
    const key = `${found.username}\n${found.password}`;
    if (key === lastSent) return;
    lastSent = key;
    ipcRenderer.send("fox:logins:attempt", found);
    watchForSuccess(field);
  }

  // A login that worked usually removes or hides the password field; single-page sites don't navigate.
  let watching = null;
  function watchForSuccess(field) {
    clearInterval(watching);
    const started = Date.now();
    watching = setInterval(() => {
      if (!visible(field)) {
        clearInterval(watching);
        ipcRenderer.send("fox:logins:gone");
      } else if (Date.now() - started > 20_000) clearInterval(watching);
    }, 500);
  }

  const scopeOf = target => target?.closest?.("form") ?? document;
  document.addEventListener("submit", event => {
    if (event.isTrusted && event.target instanceof HTMLFormElement) attempt(event.target);
  }, true);
  // Sites that sign in with a script instead of a real form: count clicks on submit buttons, or on
  // buttons that say so, but not on others like "show password".
  const SUBMIT_WORDS = /log ?in|sign ?in|sign ?up|register|create|continue|next|submit|save|change|update|verify|enter|go\b/iu;
  document.addEventListener("click", event => {
    if (!event.isTrusted) return;
    const button = event.target?.closest?.('button, input[type="submit"], input[type="button"], [role="button"]');
    if (!button) return;
    const submits = (button instanceof HTMLButtonElement && button.type === "submit" && button.form) || (button instanceof HTMLInputElement && button.type === "submit");
    const label = `${button.textContent ?? ""} ${button.value ?? ""} ${button.getAttribute("aria-label") ?? ""}`;
    if (submits || SUBMIT_WORDS.test(label)) attempt(scopeOf(button));
  }, true);
  document.addEventListener("keydown", event => {
    if (event.isTrusted && event.key === "Enter" && event.target instanceof HTMLInputElement) attempt(scopeOf(event.target));
  }, true);

  // Offer a generated password when a sign-up or change-password field gets focus.
  const offered = new WeakSet();
  document.addEventListener("focusin", event => {
    const field = event.target;
    if (!event.isTrusted || !(field instanceof HTMLInputElement) || field.type !== "password" || offered.has(field)) return;
    const siblings = passwordFields(field.form ?? document).filter(visible);
    const signUp = isNewField(field) || (siblings.length >= 2 && siblings.indexOf(field) > 0 && !field.value);
    if (!signUp || field.value) return;
    offered.add(field);
    ipcRenderer.send("fox:logins:new-field");
  }, true);

  // A one-time-code field: autocomplete="one-time-code", or a text-like input named or labelled otp/2fa/code
  // (not zip, promo or country codes), or a row of one-digit boxes. Keep in step with credential-fill.mjs.
  const OTP_HINT = /otp|2fa|totp|mfa|one[-_ ]?time|verification[-_ ]?code|security[-_ ]?code|auth(?:enticator)?[-_ ]?code|(?:^|[^a-z])code(?:$|[^a-z])/iu;
  const OTP_EXCLUDE = /zip|postal|post[-_ ]?code|promo|coupon|voucher|gift|country|area|referral|invite|discount|captcha/iu;
  const labelOf = element => [element.name, element.id, element.getAttribute("aria-label"), element.placeholder, element.labels?.[0]?.textContent].filter(Boolean).join(" ");
  const hasOtpField = () => {
    const inputs = [...document.querySelectorAll("input")].filter(element => ["text", "tel", "number", ""].includes(element.type) && !element.readOnly && visible(element));
    if (inputs.some(element => element.autocomplete === "one-time-code")) return true;
    if (inputs.some(element => Number(element.maxLength) !== 1 && OTP_HINT.test(labelOf(element)) && !OTP_EXCLUDE.test(labelOf(element)))) return true;
    return inputs.filter(element => Number(element.maxLength) === 1).length >= 6;
  };

  // Tell Squelch whether this page has a login or sign-up form, so it can show the key button.
  let reported = "";
  let timer = null;
  const report = () => {
    timer = null;
    const fields = passwordFields().filter(visible);
    const state = { login: fields.length > 0, signup: fields.some(isNewField) || fields.length >= 2, otp: hasOtpField() };
    const key = JSON.stringify(state);
    if (key === reported) return;
    reported = key;
    ipcRenderer.send("fox:logins:form", state);
  };
  const soon = () => { if (!timer) timer = setTimeout(report, 700); };
  addEventListener("DOMContentLoaded", () => {
    report();
    new MutationObserver(soon).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ["type", "style", "class", "hidden"] });
  });
})();
