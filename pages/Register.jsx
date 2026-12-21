import { useCallback, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import GoogleSignIn from "../components/GoogleSignIn";
import PasswordInput from "../components/PasswordInput";
import { useAuth } from "../context/AuthContext";
import { useService } from "../hooks/useService";
import { call } from "../utils/api";
import { messageFor } from "../shared/errors";
import { setFlash } from "../utils/storage";

export default function Register() {
  const { register, googleLogin } = useAuth();
  const navigate = useNavigate();
  const [message, setMessage] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [googleBusy, setGoogleBusy] = useState(false);
  const [wardId, setWardId] = useState("ward-35");
  const [phone, setPhone] = useState("");
  const [otpCode, setOtpCode] = useState("");
  const [otpSent, setOtpSent] = useState("");
  const [otpBusy, setOtpBusy] = useState(false);
  const [otpHint, setOtpHint] = useState("");
  const [verificationToken, setVerificationToken] = useState("");

  const loadWards = useCallback(() => call("listWards"), []);
  const { data: wards } = useService(loadWards);

  const loadSettings = useCallback(() => call("getSettings"), []);
  const { data: settingsData } = useService(loadSettings, { live: false });
  const phoneVerificationRequired =
    settingsData?.settings?.requirePhoneVerification !== false;

  function changePhone(value) {
    setPhone(value);
    // A new number invalidates an old code or token.
    setOtpSent("");
    setOtpCode("");
    setOtpHint("");
    setVerificationToken("");
  }

  async function sendCode() {
    setMessage("");
    setOtpHint("");
    setOtpBusy(true);

    try {
      const result = await call("requestPhoneOtp", {
        phone,
        purpose: "registration",
      });
      setOtpSent(result.phone || "your mobile number");
      setOtpHint(
        result.devCode
          ? `Demo mode: WhatsApp is not connected, use code ${result.devCode}.`
          : ""
      );
    } catch (error) {
      setMessage(messageFor(error));
    } finally {
      setOtpBusy(false);
    }
  }

  async function verifyCode() {
    setMessage("");
    setOtpBusy(true);

    try {
      const result = await call("verifyPhoneOtp", {
        phone,
        code: otpCode,
        purpose: "registration",
      });
      setVerificationToken(result.verificationToken);
      setOtpHint("Mobile number verified. You can create your account now.");
    } catch (error) {
      setMessage(messageFor(error));
    } finally {
      setOtpBusy(false);
    }
  }

  async function submit(event) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const password = String(data.get("password"));
    const confirmation = String(data.get("confirmPassword"));
    const aadhaarDigits = String(data.get("aadhaarNumber") ?? "").replace(/[\s-]/g, "");
    const mobileDigits = String(phone ?? "").replace(/\D/g, "").slice(-10);

    if (mobileDigits.length !== 10) {
      setMessage("Enter a valid 10-digit mobile number.");
      return;
    }

    if (!verificationToken && phoneVerificationRequired) {
      setMessage("Verify your mobile number with the WhatsApp code before continuing.");
      return;
    }

    if (!/^\d{12}$/.test(aadhaarDigits)) {
      setMessage("Aadhaar number must contain exactly 12 digits.");
      return;
    }

    if (password !== confirmation) {
      setMessage("The two passwords do not match.");
      return;
    }

    setMessage("");
    setSubmitting(true);
    const result = await register({
      name: data.get("name"),
      email: data.get("email"),
      phone,
      ...(verificationToken ? { phoneVerificationToken: verificationToken } : {}),
      aadhaarNumber: aadhaarDigits,
      wardId: data.get("wardId"),
      password,
    });
    setSubmitting(false);

    if (!result.ok) {
      setMessage(result.message);
      return;
    }

    navigate("/dashboard", { replace: true });
  }

  async function continueWithGoogle(credential) {
    setMessage("");
    setGoogleBusy(true);
    const result = await googleLogin(credential);
    setGoogleBusy(false);

    if (!result.ok) {
      setMessage(result.message);
      return;
    }

    setFlash(
      result.isNew
        ? "Your Google account is ready. Add Aadhaar in Settings to report issues."
        : "Signed in with Google. Welcome back!"
    );
    navigate("/dashboard", { replace: true });
  }

  return (
    <section className="form-page auth-page">
      <div className="auth-card">
        <p className="eyebrow eyebrow-dark">JOIN YOUR NEIGHBOURS</p>
        <h1>Make your voice <em>count.</em></h1>
        <p>Create an account to report issues and follow them until they are fixed.</p>

        <form onSubmit={submit} className="auth-form" noValidate>
          <label>Full name
            <input name="name" required autoComplete="name" minLength="2" maxLength="60" placeholder="Full name" />
          </label>
          <label>Mobile number
            <input
              name="phone"
              type="tel"
              required
              autoComplete="tel"
              inputMode="numeric"
              placeholder="+91 98765 43210"
              value={phone}
              onChange={(event) => changePhone(event.target.value)}
            />
          </label>

          <div className="whatsapp-verify-block">
            <div className="verification-actions">
              <button
                type="button"
                className="small-button"
                onClick={sendCode}
                disabled={otpBusy || phone.replace(/\D/g, "").length < 10 || Boolean(verificationToken)}
              >
                {otpBusy && !otpSent ? "Sending…" : otpSent ? "Resend code" : "Send WhatsApp code"}
              </button>

              {otpSent && !verificationToken && (
                <input
                  type="text"
                  inputMode="numeric"
                  maxLength="6"
                  placeholder="6-digit code"
                  value={otpCode}
                  onChange={(event) =>
                    setOtpCode(event.target.value.replace(/\D/g, "").slice(0, 6))
                  }
                  aria-label="WhatsApp verification code"
                />
              )}

              {otpSent && !verificationToken && (
                <button
                  type="button"
                  className="small-button"
                  onClick={verifyCode}
                  disabled={otpBusy || otpCode.length !== 6}
                >
                  {otpBusy ? "Checking…" : "Verify"}
                </button>
              )}
            </div>

            {otpSent && (
              <p className="label-hint" role="status">
                {verificationToken
                  ? "✓ Mobile number verified."
                  : `Code sent to ${otpSent} on WhatsApp.`}
              </p>
            )}
            {otpHint && <p className="label-hint">{otpHint}</p>}
            <p className="label-hint">
              We use this number only for complaint updates on WhatsApp. It is never shown publicly.
            </p>
          </div>
          <label>Email address <span className="label-hint">optional</span>
            <input name="email" type="email" autoComplete="email" placeholder="you@example.com" />
          </label>
          <label>Aadhaar number
            <input
              name="aadhaarNumber"
              required
              autoComplete="off"
              inputMode="numeric"
              maxLength="14"
              placeholder="12-digit Aadhaar number"
              aria-describedby="aadhaar-hint"
            />
          </label>
          <p className="label-hint" id="aadhaar-hint">
            Exactly 12 digits. Stored encrypted and shown only as XXXX XXXX 1234.
          </p>
          <label>Your ward
            <select name="wardId" value={wardId} onChange={(event) => setWardId(event.target.value)}>
              <option value="">Select your ward</option>
              {(wards?.items || []).map((ward) => (
                <option key={ward.id} value={ward.id}>{ward.name} · {ward.area}</option>
              ))}
            </select>
          </label>
          <label htmlFor="register-password">Password
            <PasswordInput
              id="register-password"
              name="password"
              label="Password"
              required
              minLength="8"
              autoComplete="new-password"
              placeholder="At least 8 characters, one number"
            />
          </label>
          <label htmlFor="register-confirm">Confirm password
            <PasswordInput
              id="register-confirm"
              name="confirmPassword"
              label="Confirm password"
              required
              minLength="8"
              autoComplete="new-password"
              placeholder="Repeat your password"
            />
          </label>

          {message && <p className="form-message" role="alert">{message}</p>}

          <button className="button button-dark full-button" type="submit" disabled={submitting}>
            {submitting ? "Creating account…" : "Create account"} <span aria-hidden="true">↗</span>
          </button>
        </form>

        <GoogleSignIn
          busy={googleBusy}
          disabled={submitting || googleBusy}
          onCredential={continueWithGoogle}
          onError={setMessage}
        />
        <p className="google-fineprint">
          A Google account is created instantly. Add your Aadhaar in Settings to
          report issues.
        </p>

        <p className="auth-switch">Already registered? <Link to="/login">Sign in</Link></p>
        <p className="local-note">
          Accounts and reports are stored on this device unless the city API is enabled.
        </p>
        <p className="auth-switch auth-switch-muted">
          <Link to="/">← Back to public home</Link>
        </p>
      </div>
    </section>
  );
}
