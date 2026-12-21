import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useAuth } from "../context/AuthContext";
import { useService } from "../hooks/useService";
import { messageFor } from "../shared/errors";
import { call } from "../utils/api";
import { formatDate } from "../utils/format";

export default function Settings() {
  const { user, updateProfile, submitAadhaar, logout } = useAuth();
  const navigate = useNavigate();
  const [detailsMessage, setDetailsMessage] = useState("");
  const [passwordMessage, setPasswordMessage] = useState("");
  const [aadhaarMessage, setAadhaarMessage] = useState("");
  const [savingDetails, setSavingDetails] = useState(false);
  const [savingPassword, setSavingPassword] = useState(false);
  const [savingAadhaar, setSavingAadhaar] = useState(false);
  const [wardId, setWardId] = useState(user?.wardId || "");
  const [phone, setPhone] = useState(user?.phone || "");
  const [otpSent, setOtpSent] = useState("");
  const [otpCode, setOtpCode] = useState("");
  const [otpBusy, setOtpBusy] = useState(false);
  const [otpHint, setOtpHint] = useState("");
  const [verificationToken, setVerificationToken] = useState("");

  // Keep the controlled select in sync with the saved profile (the ward list
  // itself arrives asynchronously).
  useEffect(() => {
    setWardId(user?.wardId || "");
    setPhone(user?.phone || "");
    setOtpSent("");
    setOtpCode("");
    setOtpHint("");
    setVerificationToken("");
  }, [user?.wardId, user?.phone]);

  const phoneChanged =
    String(phone || "").replace(/\D/g, "").slice(-10) !==
    String(user?.phone || "").replace(/\D/g, "").slice(-10);

  function changePhone(value) {
    setPhone(value);
    setOtpSent("");
    setOtpCode("");
    setOtpHint("");
    setVerificationToken("");
  }

  async function sendPhoneCode() {
    setDetailsMessage("");
    setOtpHint("");
    setOtpBusy(true);

    try {
      const result = await call("requestPhoneOtp", { phone, purpose: "profile" });
      setOtpSent(result.phone || "your mobile number");
      setOtpHint(
        result.devCode
          ? `Demo mode: WhatsApp is not connected, use code ${result.devCode}.`
          : ""
      );
    } catch (error) {
      setDetailsMessage(messageFor(error));
    } finally {
      setOtpBusy(false);
    }
  }

  async function verifyPhoneCode() {
    setDetailsMessage("");
    setOtpBusy(true);

    try {
      const result = await call("verifyPhoneOtp", {
        phone,
        code: otpCode,
        purpose: "profile",
      });
      setVerificationToken(result.verificationToken);
      setOtpHint("Mobile number verified. Save your profile to use it for WhatsApp updates.");
    } catch (error) {
      setDetailsMessage(messageFor(error));
    } finally {
      setOtpBusy(false);
    }
  }

  const loadWards = useCallback(() => call("listWards"), []);
  const { data: wardsData } = useService(loadWards);
  const wards = wardsData?.items || [];
  const verificationStatus = user?.verificationStatus || "Pending";
  const verificationBadge =
    verificationStatus === "Verified"
      ? "pill pill-ok"
      : verificationStatus === "Rejected"
        ? "pill pill-bad"
        : "pill pill-warn";

  async function saveDetails(event) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);

    if (phoneChanged && phone && !verificationToken) {
      setDetailsMessage("Verify the new mobile number with the WhatsApp code before saving.");
      return;
    }

    setSavingDetails(true);
    const result = await updateProfile({
      name: data.get("name"),
      phone,
      wardId: data.get("wardId"),
      ...(phoneChanged && verificationToken ? { phoneVerificationToken: verificationToken } : {}),
    });
    setSavingDetails(false);
    setDetailsMessage(result.ok ? "Profile updated." : result.message);
  }

  async function saveAadhaar(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const digits = String(data.get("aadhaarNumber") ?? "").replace(/[\s-]/g, "");

    if (!/^\d{12}$/.test(digits)) {
      setAadhaarMessage("Aadhaar number must contain exactly 12 digits.");
      return;
    }

    setSavingAadhaar(true);
    const result = await submitAadhaar({ aadhaarNumber: digits });
    setSavingAadhaar(false);
    setAadhaarMessage(result.message);

    if (result.ok) form.reset();
  }

  async function savePassword(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);

    if (data.get("newPassword") !== data.get("confirmPassword")) {
      setPasswordMessage("The two passwords do not match.");
      return;
    }

    setSavingPassword(true);

    try {
      const result = await call("changePassword", {
        currentPassword: data.get("currentPassword"),
        newPassword: data.get("newPassword"),
      });
      setPasswordMessage(result.message);
      form.reset();
    } catch (error) {
      setPasswordMessage(messageFor(error));
    } finally {
      setSavingPassword(false);
    }
  }

  return (
    <div className="container">
      <h1>Account settings</h1>
      <p className="page-intro">
        Your profile, contact details, identity verification and password in one place.
      </p>

      <div className="profile-grid">
        <section className="profile-card">
          <h2>Personal details</h2>

          <form onSubmit={saveDetails} className="auth-form" noValidate>
            <label>Full name
              <input name="name" defaultValue={user?.name || ""} required minLength="2" maxLength="60" />
            </label>
            <label>Email address
              <input value={user?.email || ""} readOnly disabled />
            </label>
            <label>Phone
              <input
                name="phone"
                type="tel"
                inputMode="numeric"
                placeholder="+91 98765 43210"
                value={phone}
                onChange={(event) => changePhone(event.target.value)}
              />
            </label>
            <p className="label-hint">
              {user?.phoneVerified && !phoneChanged
                ? "✓ Verified for WhatsApp complaint updates."
                : phone
                  ? "Unverified. Verify this number to receive WhatsApp updates."
                  : "No mobile number saved yet."}
            </p>

            {phone && (phoneChanged || !user?.phoneVerified) && (
              <div className="whatsapp-verify-block">
                <div className="verification-actions">
                  <button
                    type="button"
                    className="small-button"
                    onClick={sendPhoneCode}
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
                      onClick={verifyPhoneCode}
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
              </div>
            )}
            <label>Ward
              <select name="wardId" value={wardId} onChange={(event) => setWardId(event.target.value)}>
                <option value="">Not set</option>
                {wards.map((ward) => (
                  <option key={ward.id} value={ward.id}>{ward.name} · {ward.area}</option>
                ))}
              </select>
            </label>

            {detailsMessage && <p className="form-message" role="status">{detailsMessage}</p>}

            <button className="button button-dark" type="submit" disabled={savingDetails}>
              {savingDetails ? "Saving…" : "Save changes"}
            </button>
          </form>
        </section>

        <aside className="profile-side">
          <section className="profile-card identity-card">
            <h2>Identity Verification</h2>

            <p className="identity-status">
              <span>Aadhaar status</span>
              <span className={verificationBadge}>{verificationStatus}</span>
            </p>

            <p>
              <b>Aadhaar number</b>
              <br />
              {user?.aadhaarMasked || "XXXX XXXX ----"}
            </p>

            {user?.aadhaarVerified && user?.aadhaarVerifiedAt && (
              <p><b>Verified on</b><br />{formatDate(user.aadhaarVerifiedAt)}</p>
            )}

            {verificationStatus === "Pending" && (
              <p className="identity-note">
                Your Aadhaar is waiting for city office review. You can submit complaints
                once it is verified.
              </p>
            )}

            {verificationStatus === "Rejected" && (
              <p className="identity-note">
                Your Aadhaar verification was rejected.
                {user?.verificationRemarks ? ` Reason: ${user.verificationRemarks}` : ""}
                {" "}You can correct the number and resubmit below.
              </p>
            )}

            {verificationStatus === "Verified" ? (
              <p className="identity-note">
                Your identity is verified. Only the last four digits are shown here.
              </p>
            ) : (
              <form onSubmit={saveAadhaar} className="auth-form" noValidate>
                <label>Aadhaar number
                  <input
                    name="aadhaarNumber"
                    required
                    autoComplete="off"
                    inputMode="numeric"
                    maxLength="14"
                    placeholder="12-digit Aadhaar number"
                  />
                </label>
                <p className="label-hint">
                  Stored encrypted. The city office and you will only see XXXX XXXX 1234.
                </p>

                {aadhaarMessage && (
                  <p className="form-message" role="status">{aadhaarMessage}</p>
                )}

                <button className="button button-dark" type="submit" disabled={savingAadhaar}>
                  {savingAadhaar
                    ? "Submitting…"
                    : verificationStatus === "Rejected"
                      ? "Resubmit Aadhaar"
                      : "Submit for verification"}
                </button>
              </form>
            )}
          </section>

          <section className="profile-card">
            <h2>Account</h2>
            {user?.profilePhoto && (
              <img
                className="profile-avatar"
                src={user.profilePhoto}
                alt={`${user.name || "Resident"} profile`}
                referrerPolicy="no-referrer"
              />
            )}
            <p><b>Email</b><br />{user?.email}</p>
            <p>
              <b>Sign-in method</b>
              <br />
              {user?.authProvider === "Google"
                ? "Google"
                : user?.googleLinked
                  ? "Email and password · Google linked"
                  : "Email and password"}
            </p>
            <p><b>Role</b><br />{user?.role === "admin" ? "City administrator" : "Resident"}</p>
            <p><b>Member since</b><br />{formatDate(user?.createdAt)}</p>
            <button
              className="button button-dark"
              type="button"
              onClick={() => {
                logout();
                navigate("/", { replace: true });
              }}
            >
              Sign out
            </button>
          </section>

          <section className="profile-card">
            <h2>Password</h2>
            {user?.authProvider === "Google" && (
              <p className="identity-note">
                This account was created with Google, so it has no password yet.
                If you want email sign-in too, use “Forgot password?” on the
                sign-in page first, then return here to change it.
              </p>
            )}
            <form onSubmit={savePassword} className="auth-form" noValidate>
              <label>Current password
                <input name="currentPassword" type="password" required autoComplete="current-password" />
              </label>
              <label>New password
                <input
                  name="newPassword"
                  type="password"
                  required
                  minLength="8"
                  autoComplete="new-password"
                  placeholder="At least 8 characters, one number"
                />
              </label>
              <label>Confirm new password
                <input name="confirmPassword" type="password" required minLength="8" autoComplete="new-password" />
              </label>

              {passwordMessage && <p className="form-message" role="status">{passwordMessage}</p>}

              <button className="button button-dark" type="submit" disabled={savingPassword}>
                {savingPassword ? "Updating…" : "Update password"}
              </button>
            </form>
          </section>
        </aside>
      </div>
    </div>
  );
}
