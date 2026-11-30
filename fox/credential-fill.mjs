export function buildCredentialFillScript({ username, password }) {
  if (typeof username !== "string" || typeof password !== "string") throw new TypeError("Credential values are required");
  return `(() => {
    const username = ${JSON.stringify(username)};
    const password = ${JSON.stringify(password)};
    const visible = element => {
      const style = getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return !element.disabled && style.display !== "none" && style.visibility !== "hidden" &&
        Number(style.opacity) !== 0 && rect.width > 0 && rect.height > 0;
    };
    const passwordField = [...document.querySelectorAll('input[type="password"]')].find(visible);
    if (!passwordField) return { filled: false, reason: "no_password_field" };
    const form = passwordField.form;
    const usernameField = [...document.querySelectorAll('input[autocomplete="username"], input[type="email"], input[type="text"], input:not([type])')]
      .find(element => visible(element) && element !== passwordField && (!form || element.form === form));
    const setValue = (element, value) => {
      const setter = Object.getOwnPropertyDescriptor(element.constructor.prototype, "value")?.set;
      if (setter) setter.call(element, value); else element.value = value;
      element.dispatchEvent(new Event("input", { bubbles: true }));
      element.dispatchEvent(new Event("change", { bubbles: true }));
    };
    if (usernameField && username) setValue(usernameField, username);
    setValue(passwordField, password);
    return { filled: true, usernameFilled: Boolean(usernameField && username) };
  })()`;
}

// Puts a generated password into the sign-up or change-password fields (new password and its confirmation).
export function buildNewPasswordFillScript(password) {
  if (typeof password !== "string" || !password) throw new TypeError("A password is required");
  return `(() => {
    const password = ${JSON.stringify(password)};
    const visible = element => {
      const style = getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return !element.disabled && style.display !== "none" && style.visibility !== "hidden" && rect.width > 0 && rect.height > 0;
    };
    const hint = /new|confirm|repeat|retype|again|signup|sign-up|register|create/i;
    const fields = [...document.querySelectorAll('input[type="password"]')].filter(visible);
    const focused = document.activeElement?.type === "password" ? document.activeElement : null;
    const scope = focused?.form ? fields.filter(field => field.form === focused.form) : fields;
    const marked = scope.filter(field => /new-password/.test(field.autocomplete) || hint.test(field.name + " " + field.id + " " + (field.getAttribute("aria-label") || "") + " " + (field.placeholder || "")));
    const targets = marked.length ? marked : scope.length >= 3 ? scope.slice(-2) : scope;
    for (const field of targets) {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      if (setter) setter.call(field, password); else field.value = password;
      field.dispatchEvent(new Event("input", { bubbles: true }));
      field.dispatchEvent(new Event("change", { bubbles: true }));
    }
    return { filled: targets.length };
  })()`;
}

// Finds the one-time-code input on a page: autocomplete="one-time-code", or a visible text-like input named
// or labelled otp/2fa/totp/code. `OTP_FIELD_HINT` is repeated in preload-logins.cjs (a sandboxed preload can't import it).
export const OTP_FIELD_HINT = String.raw`otp|2fa|totp|mfa|one[-_ ]?time|verification[-_ ]?code|security[-_ ]?code|auth(?:enticator)?[-_ ]?code|(?:^|[^a-z])code(?:$|[^a-z])`;
export const OTP_FIELD_EXCLUDE = String.raw`zip|postal|post[-_ ]?code|promo|coupon|voucher|gift|country|area|referral|invite|discount|captcha`;

// Puts a one-time code into the field (or, for one-digit boxes, one digit per box). The code goes in as a
// JSON string literal into the isolated world and is never logged.
export function buildOtpFillScript(code) {
  if (typeof code !== "string" || !/^\d{4,10}$/u.test(code)) throw new TypeError("A numeric code is required");
  return `(() => {
    const code = ${JSON.stringify(code)};
    const hint = new RegExp(${JSON.stringify(OTP_FIELD_HINT)}, "iu");
    const exclude = new RegExp(${JSON.stringify(OTP_FIELD_EXCLUDE)}, "iu");
    const visible = element => {
      const style = getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return !element.disabled && !element.readOnly && style.display !== "none" && style.visibility !== "hidden" &&
        Number(style.opacity) !== 0 && rect.width > 0 && rect.height > 0;
    };
    const describe = element => [element.name, element.id, element.getAttribute("aria-label"), element.placeholder,
      element.labels?.[0]?.textContent].filter(Boolean).join(" ");
    const textLike = element => ["text", "tel", "number", "", "password"].includes(element.type) && !(element.type === "password" && !/otp|2fa|totp/iu.test(describe(element)));
    const inputs = [...document.querySelectorAll("input")].filter(element => visible(element) && textLike(element));
    const setValue = (element, value) => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      if (setter) setter.call(element, value); else element.value = value;
      element.dispatchEvent(new Event("input", { bubbles: true }));
      element.dispatchEvent(new Event("change", { bubbles: true }));
    };
    const single = inputs.find(element => element.autocomplete === "one-time-code") ??
      inputs.find(element => Number(element.maxLength) !== 1 && hint.test(describe(element)) && !exclude.test(describe(element)));
    if (single) { setValue(single, code); return { filled: true, boxes: 1 }; }
    const boxes = inputs.filter(element => Number(element.maxLength) === 1);
    if (boxes.length >= code.length) {
      const group = boxes.slice(0, code.length);
      group.forEach((element, index) => setValue(element, code[index]));
      return { filled: true, boxes: group.length };
    }
    return { filled: false };
  })()`;
}
