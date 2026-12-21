import { useCallback, useEffect, useMemo, useState } from "react";
import { useService } from "../../hooks/useService";
import { EMAIL_TEMPLATES, WHATSAPP_TEMPLATES } from "../../shared/constants";
import { messageFor } from "../../shared/errors";
import { call } from "../../utils/api";
import { formatDateTime } from "../../utils/format";

const TEMPLATE_LABELS = {
  complaintSubmitted: "Complaint registration",
  complaintAccepted: "Complaint accepted",
  officerAssigned: "Officer assigned",
  workStarted: "Work started",
  complaintResolved: "Complaint resolved",
  complaintClosed: "Complaint closed",
  complaintReopened: "Complaint reopened",
};

const templateDefaults = () =>
  Object.fromEntries(
    Object.entries(EMAIL_TEMPLATES).map(([key, template]) => [
      key,
      { subject: template.subject, body: template.body },
    ])
  );

export default function AdminSettings() {
  const load = useCallback(() => call("getSettings"), []);
  const { data, loading, error: loadError, reload } = useService(load);

  const loadOutbox = useCallback(() => call("listEmailOutbox", { limit: 25 }), []);
  const { data: outboxData, reload: reloadOutbox } = useService(loadOutbox);

  const loadPolicies = useCallback(() => call("listSlaPolicies"), []);
  const { data: policyData, reload: reloadPolicies } = useService(loadPolicies, { live: false });

  const loadWhatsApp = useCallback(() => call("whatsappSettings"), []);
  const { data: waData, reload: reloadWhatsApp } = useService(loadWhatsApp, { live: false });

  const loadWaOutbox = useCallback(() => call("listWhatsAppOutbox", { limit: 25 }), []);
  const { data: waOutboxData, reload: reloadWaOutbox } = useService(loadWaOutbox, { live: false });

  const [waForm, setWaForm] = useState(null);
  const [waMessage, setWaMessage] = useState("");
  const [waError, setWaError] = useState("");
  const [waSaving, setWaSaving] = useState(false);
  const [waCredentials, setWaCredentials] = useState({
    accessToken: "",
    phoneNumberId: "",
    apiUrl: "",
    verifyToken: "",
  });
  const [testPhone, setTestPhone] = useState("");
  const [testBusy, setTestBusy] = useState(false);

  const [policyHours, setPolicyHours] = useState({});
  const [policyMessage, setPolicyMessage] = useState("");
  const [policyError, setPolicyError] = useState("");
  const [form, setForm] = useState(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!data?.settings) return;
    const templates = templateDefaults();
    for (const [key, value] of Object.entries(data.settings.emailTemplates || {})) {
      if (templates[key]) templates[key] = { ...templates[key], ...value };
    }
    setForm({ ...data.settings, emailTemplates: templates });
  }, [data]);

  useEffect(() => {
    if (!policyData?.items) return;
    setPolicyHours(
      Object.fromEntries(policyData.items.map((item) => [item.categoryId, item.hours]))
    );
  }, [policyData]);

  /* The WhatsApp panel keeps its own draft so editing a template does not
     re-render the general city settings form. */
  useEffect(() => {
    if (!waData) return;
    setWaForm({
      enabled: waData.enabled,
      adminAlerts: waData.adminAlerts,
      officerAlerts: waData.officerAlerts,
      requireVerifiedPhone: waData.requireVerifiedPhone,
      mode: waData.mode || "text",
      language: waData.language || "en",
      trackingBaseUrl: waData.trackingBaseUrl || "",
      provider: waData.provider || "meta",
      configured: Boolean(waData.configured),
      accessTokenSet: Boolean(waData.accessTokenSet),
      verifyTokenSet: Boolean(waData.verifyTokenSet),
      phoneNumberId: waData.phoneNumberId || "",
      stats: waData.stats || {},
      templates: Object.fromEntries(
        Object.entries(waData.templates || {}).map(([key, template]) => [
          key,
          { ...template },
        ])
      ),
    });
  }, [waData]);

  const update = (field, value) => setForm((current) => ({ ...current, [field]: value }));

  const savePolicy = async (categoryId) => {
    setPolicyMessage("");
    setPolicyError("");

    try {
      const result = await call("saveSlaPolicy", {
        categoryId,
        hours: Number(policyHours[categoryId]),
      });
      setPolicyMessage(result.message);
      await reloadPolicies();
    } catch (requestError) {
      setPolicyError(messageFor(requestError));
    }
  };

  const updateTemplate = (key, field, value) =>
    setForm((current) => ({
      ...current,
      emailTemplates: {
        ...current.emailTemplates,
        [key]: { ...current.emailTemplates[key], [field]: value },
      },
    }));

  const outbox = outboxData?.items || [];
  const waOutbox = waOutboxData?.items || [];
  const waStats = waForm?.stats || {};

  const delivered = useMemo(
    () => outbox.filter((item) => item.status === "sent").length,
    [outbox]
  );

  const submit = async (event) => {
    event.preventDefault();
    if (!form) return;

    setSaving(true);
    setMessage("");
    setError("");

    try {
      const result = await call("saveSettings", {
        cityName: form.cityName,
        department: form.department,
        supportEmail: form.supportEmail,
        slaDays: form.slaDays,
        duplicateWindowDays: form.duplicateWindowDays,
        escalationStageHours: form.escalationStageHours,
        slaNearThresholdPercent: form.slaNearThresholdPercent,
        autoAssignWard: form.autoAssignWard,
        autoAssignOfficer: form.autoAssignOfficer,
        requireWorkPhotos: form.requireWorkPhotos,
        allowRegistration: form.allowRegistration,
        requirePhoneVerification: form.requirePhoneVerification !== false,
        notifyOnNewComplaint: form.notifyOnNewComplaint,
        emailNotifications: form.emailNotifications,
        emailTemplates: form.emailTemplates,
      });
      setForm((current) => ({ ...current, ...result.settings }));
      setMessage(result.message);
      await Promise.all([reload(), reloadOutbox()]);
    } catch (requestError) {
      setError(messageFor(requestError));
    } finally {
      setSaving(false);
    }
  };

  const updateWa = (field, value) =>
    setWaForm((current) => (current ? { ...current, [field]: value } : current));

  const updateWaTemplate = (key, field, value) =>
    setWaForm((current) =>
      current
        ? {
            ...current,
            templates: {
              ...current.templates,
              [key]: { ...current.templates[key], [field]: value },
            },
          }
        : current
    );

  const saveWhatsApp = async () => {
    if (!waForm) return;

    setWaSaving(true);
    setWaMessage("");
    setWaError("");

    try {
      const result = await call("saveWhatsAppSettings", {
        enabled: waForm.enabled,
        adminAlerts: waForm.adminAlerts,
        officerAlerts: waForm.officerAlerts,
        requireVerifiedPhone: waForm.requireVerifiedPhone,
        mode: waForm.mode,
        language: waForm.language,
        trackingBaseUrl: waForm.trackingBaseUrl,
        templates: waForm.templates,
        ...(waCredentials.accessToken ? { accessToken: waCredentials.accessToken } : {}),
        ...(waCredentials.phoneNumberId
          ? { phoneNumberId: waCredentials.phoneNumberId }
          : {}),
        ...(waCredentials.apiUrl ? { apiUrl: waCredentials.apiUrl } : {}),
        ...(waCredentials.verifyToken ? { verifyToken: waCredentials.verifyToken } : {}),
      });
      setWaMessage(result.message);
      setWaCredentials({ accessToken: "", phoneNumberId: "", apiUrl: "", verifyToken: "" });
      await Promise.all([reloadWhatsApp(), reloadWaOutbox()]);
    } catch (requestError) {
      setWaError(messageFor(requestError));
    } finally {
      setWaSaving(false);
    }
  };

  const sendWhatsAppTest = async () => {
    setTestBusy(true);
    setWaMessage("");
    setWaError("");

    try {
      const result = await call("testWhatsApp", { phone: testPhone });
      setWaMessage(result.message);
      await reloadWaOutbox();
    } catch (requestError) {
      setWaError(messageFor(requestError));
    } finally {
      setTestBusy(false);
    }
  };

  if (loading || !form) {
    return (
      <section className="admin-card">
        <h2>City settings</h2>
        <p className="admin-empty">{loadError || "Loading settings…"}</p>
      </section>
    );
  }

  return (
    <>
      <section className="admin-card">
        <h2>
          City settings
          <small>Applies to every resident and report</small>
        </h2>

        <form className="admin-form" onSubmit={submit}>
          <label className="admin-field">City name
            <input
              required
              minLength="2"
              maxLength="40"
              value={form.cityName}
              onChange={(event) => update("cityName", event.target.value)}
            />
          </label>

          <label className="admin-field">Department
            <input
              required
              minLength="2"
              maxLength="80"
              value={form.department}
              onChange={(event) => update("department", event.target.value)}
            />
          </label>

          <label className="admin-field">Support email
            <input
              required
              type="email"
              value={form.supportEmail}
              onChange={(event) => update("supportEmail", event.target.value)}
            />
          </label>

          <label className="admin-field">Resolution SLA (days)
            <input
              required
              type="number"
              min="1"
              max="30"
              value={form.slaDays}
              onChange={(event) => update("slaDays", event.target.value)}
            />
          </label>

          <label className="admin-field">Duplicate detection window (days)
            <input
              type="number"
              min="1"
              max="180"
              value={form.duplicateWindowDays ?? 7}
              onChange={(event) => update("duplicateWindowDays", event.target.value)}
            />
          </label>

          <label className="admin-field">Near-deadline warning (% of SLA)
            <input
              type="number"
              min="5"
              max="50"
              value={form.slaNearThresholdPercent ?? 20}
              onChange={(event) => update("slaNearThresholdPercent", event.target.value)}
            />
          </label>

          <label className="admin-field">Hours between escalation stages
            <input
              type="number"
              min="1"
              max="168"
              value={form.escalationStageHours ?? 12}
              onChange={(event) => update("escalationStageHours", event.target.value)}
            />
          </label>

          <label className="admin-toggle">
            <input
              type="checkbox"
              checked={Boolean(form.autoAssignWard)}
              onChange={(event) => update("autoAssignWard", event.target.checked)}
            />
            Auto-assign the nearest ward from GPS
          </label>

          <label className="admin-toggle">
            <input
              type="checkbox"
              checked={Boolean(form.autoAssignOfficer)}
              onChange={(event) => update("autoAssignOfficer", event.target.checked)}
            />
            Auto-assign the suggested officer without admin review
          </label>

          <label className="admin-toggle">
            <input
              type="checkbox"
              checked={form.requireWorkPhotos !== false}
              onChange={(event) => update("requireWorkPhotos", event.target.checked)}
            />
            Require before and after photos before a complaint is resolved
          </label>

          <label className="admin-toggle">
            <input
              type="checkbox"
              checked={form.allowRegistration !== false}
              onChange={(event) => update("allowRegistration", event.target.checked)}
            />
            Allow new resident registrations
          </label>

          <label className="admin-toggle">
            <input
              type="checkbox"
              checked={form.requirePhoneVerification !== false}
              onChange={(event) => update("requirePhoneVerification", event.target.checked)}
            />
            Require a WhatsApp code to verify the mobile number at registration
          </label>

          <label className="admin-toggle">
            <input
              type="checkbox"
              checked={Boolean(form.notifyOnNewComplaint)}
              onChange={(event) => update("notifyOnNewComplaint", event.target.checked)}
            />
            Notify administrators about new complaints
          </label>

          <label className="admin-toggle">
            <input
              type="checkbox"
              checked={form.emailNotifications !== false}
              onChange={(event) => update("emailNotifications", event.target.checked)}
            />
            Send email notifications for registration and status changes
          </label>

          <button type="submit" className="small-button" disabled={saving}>
            {saving ? "Saving…" : "Save settings"}
          </button>
        </form>

        {loadError && <p className="form-message" role="alert">{loadError}</p>}
        {error && <p className="form-message" role="alert">{error}</p>}
        {message && <p className="form-message" role="status">{message}</p>}
      </section>

      <section className="admin-card">
        <h2>
          Resolution SLA by category
          <small>Configurable hours · the deadline starts when a complaint is submitted</small>
        </h2>

        <p className="admin-note">
          Every complaint gets its deadline from this table. The live countdown, near-deadline
          warning and overdue escalation all use these values.
        </p>

        {(policyData?.items || []).length === 0 ? (
          <p className="admin-empty">Loading SLA policies…</p>
        ) : (
          <div className="admin-table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Category</th>
                  <th>Resolution time (hours)</th>
                  <th>In days</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {policyData.items.map((policy) => (
                  <tr key={policy.categoryId}>
                    <td>{policy.label}</td>
                    <td>
                      <input
                        type="number"
                        min="1"
                        max="720"
                        className="inline-number"
                        value={policyHours[policy.categoryId] ?? policy.hours}
                        onChange={(event) =>
                          setPolicyHours((current) => ({
                            ...current,
                            [policy.categoryId]: event.target.value,
                          }))
                        }
                        aria-label={`${policy.label} resolution hours`}
                      />
                    </td>
                    <td>{Math.round(((Number(policyHours[policy.categoryId]) || 0) / 24) * 10) / 10}</td>
                    <td>
                      <button
                        type="button"
                        className="small-button"
                        onClick={() => savePolicy(policy.categoryId)}
                      >
                        Save
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {policyError && <p className="form-message" role="alert">{policyError}</p>}
        {policyMessage && <p className="form-message" role="status">{policyMessage}</p>}
      </section>

      <section className="admin-card">
        <h2>
          Email templates
          <small>Placeholders: {"{{code}} {{citizenName}} {{issue}} {{address}} {{status}} {{ward}} {{officerName}} {{city}} {{department}}"}</small>
        </h2>

        <p className="admin-note">
          Every status change picks the matching template below. Changes are saved with the button
          above. Without SMTP configuration the messages are queued in the outbox for review.
        </p>

        <div className="template-list">
          {Object.entries(form.emailTemplates || {}).map(([key, template]) => (
            <details key={key} className="template-card">
              <summary>
                <b>{TEMPLATE_LABELS[key] || key}</b>
                <span>{template.subject}</span>
              </summary>

              <label className="admin-field">Subject
                <input
                  maxLength="200"
                  value={template.subject}
                  onChange={(event) => updateTemplate(key, "subject", event.target.value)}
                />
              </label>

              <label className="admin-field">Body
                <textarea
                  rows="5"
                  maxLength="4000"
                  value={template.body}
                  onChange={(event) => updateTemplate(key, "body", event.target.value)}
                />
              </label>

              <button
                type="button"
                className="small-button"
                onClick={() =>
                  updateTemplate(key, "body", EMAIL_TEMPLATES[key]?.body || template.body)
                }
              >
                Restore default body
              </button>
            </details>
          ))}
        </div>
      </section>

      <section className="admin-card">
        <h2>
          Email outbox
          <small>{outbox.length} recent · {delivered} sent</small>
        </h2>

        {outbox.length === 0 ? (
          <p className="admin-empty">No email has been composed yet.</p>
        ) : (
          <div className="admin-table-wrap">
            <table>
              <thead>
                <tr>
                  <th>To</th>
                  <th>Template</th>
                  <th>Subject</th>
                  <th>Status</th>
                  <th>Created</th>
                </tr>
              </thead>
              <tbody>
                {outbox.map((item) => (
                  <tr key={item.id}>
                    <td>{item.to}</td>
                    <td>{TEMPLATE_LABELS[item.templateKey] || item.templateKey || "—"}</td>
                    <td>{item.subject}</td>
                    <td>{item.status}</td>
                    <td>{formatDateTime(item.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="admin-card">
        <h2>
          WhatsApp notifications
          <small>
            {waForm?.configured ? `Connected · ${waForm.provider}` : "Not connected"}
          </small>
        </h2>

        <p className="admin-note">
          Citizens receive automatic updates on WhatsApp once their number is verified.
          Credentials are read from environment variables first; values saved here are
          encrypted and never shown again. Without a provider the messages stay in the
          outbox as queued or skipped so the workflow is never blocked.
        </p>

        {!waForm ? (
          <p className="admin-empty">Loading WhatsApp settings…</p>
        ) : (
          <>
            <div className="admin-form">
              <label className="admin-toggle">
                <input
                  type="checkbox"
                  checked={Boolean(waForm.enabled)}
                  onChange={(event) => updateWa("enabled", event.target.checked)}
                />
                Enable WhatsApp notifications
              </label>

              <label className="admin-toggle">
                <input
                  type="checkbox"
                  checked={Boolean(waForm.adminAlerts)}
                  onChange={(event) => updateWa("adminAlerts", event.target.checked)}
                />
                Alert administrators about high-priority, escalated and overdue complaints
              </label>

              <label className="admin-toggle">
                <input
                  type="checkbox"
                  checked={Boolean(waForm.officerAlerts)}
                  onChange={(event) => updateWa("officerAlerts", event.target.checked)}
                />
                Alert officers about new assignments, priority changes and escalations
              </label>

              <label className="admin-toggle">
                <input
                  type="checkbox"
                  checked={Boolean(waForm.requireVerifiedPhone)}
                  onChange={(event) => updateWa("requireVerifiedPhone", event.target.checked)}
                />
                Only send to verified mobile numbers
              </label>

              <label className="admin-field">Message mode
                <select
                  value={waForm.mode}
                  onChange={(event) => updateWa("mode", event.target.value)}
                >
                  <option value="text">Plain text (24-hour session)</option>
                  <option value="template">Approved Meta templates</option>
                </select>
              </label>

              <label className="admin-field">Template language code
                <input
                  value={waForm.language}
                  maxLength="10"
                  onChange={(event) => updateWa("language", event.target.value)}
                />
              </label>

              <label className="admin-field">Public tracking base URL
                <input
                  value={waForm.trackingBaseUrl}
                  maxLength="300"
                  placeholder="https://nagarik.bhopal.gov.in"
                  onChange={(event) => updateWa("trackingBaseUrl", event.target.value)}
                />
              </label>
            </div>

            <h3>Provider credentials</h3>
            <p className="admin-note">
              Access token {waForm.accessTokenSet ? "is set" : "is not set"} ·
              webhook token {waForm.verifyTokenSet ? "is set" : "is not set"} ·
              phone number ID {waForm.phoneNumberId || "is not set"}.
              Leave a field blank to keep its saved value.
            </p>

            <div className="admin-form">
              <label className="admin-field">Access token
                <input
                  type="password"
                  autoComplete="off"
                  value={waCredentials.accessToken}
                  placeholder="WHATSAPP_ACCESS_TOKEN"
                  onChange={(event) =>
                    setWaCredentials((current) => ({
                      ...current,
                      accessToken: event.target.value,
                    }))
                  }
                />
              </label>

              <label className="admin-field">Phone number ID
                <input
                  autoComplete="off"
                  value={waCredentials.phoneNumberId}
                  placeholder={waForm.phoneNumberId || "WHATSAPP_PHONE_NUMBER_ID"}
                  onChange={(event) =>
                    setWaCredentials((current) => ({
                      ...current,
                      phoneNumberId: event.target.value,
                    }))
                  }
                />
              </label>

              <label className="admin-field">API URL (optional for compatible providers)
                <input
                  autoComplete="off"
                  value={waCredentials.apiUrl}
                  placeholder="https://graph.facebook.com/v21.0/..."
                  onChange={(event) =>
                    setWaCredentials((current) => ({
                      ...current,
                      apiUrl: event.target.value,
                    }))
                  }
                />
              </label>

              <label className="admin-field">Webhook verify token
                <input
                  type="password"
                  autoComplete="off"
                  value={waCredentials.verifyToken}
                  placeholder="WHATSAPP_VERIFY_TOKEN"
                  onChange={(event) =>
                    setWaCredentials((current) => ({
                      ...current,
                      verifyToken: event.target.value,
                    }))
                  }
                />
              </label>
            </div>

            <h3>Test integration</h3>
            <div className="verification-actions">
              <input
                type="tel"
                inputMode="numeric"
                value={testPhone}
                placeholder="+91 98765 43210"
                aria-label="Test phone number"
                onChange={(event) => setTestPhone(event.target.value)}
              />
              <button
                type="button"
                className="small-button"
                onClick={sendWhatsAppTest}
                disabled={testBusy || testPhone.replace(/\D/g, "").length < 10}
              >
                {testBusy ? "Sending…" : "Send test message"}
              </button>
            </div>

            {waError && <p className="form-message" role="alert">{waError}</p>}
            {waMessage && <p className="form-message" role="status">{waMessage}</p>}

            <h3>Message templates</h3>
            <p className="admin-note">
              Placeholders: {"{{code}} {{citizenName}} {{category}} {{status}} {{officerName}} {{expectedResolution}} {{trackingLink}} {{ward}} {{reason}} {{escalationRole}}"}
            </p>

            <div className="template-list">
              {Object.entries(waForm.templates).map(([key, template]) => (
                <details key={key} className="template-card">
                  <summary>
                    <b>{WHATSAPP_TEMPLATES[key]?.label || key}</b>
                    <span>{template.name || "text message"}</span>
                  </summary>

                  <label className="admin-field">Approved template name
                    <input
                      maxLength="80"
                      value={template.name || ""}
                      onChange={(event) => updateWaTemplate(key, "name", event.target.value)}
                    />
                  </label>

                  <label className="admin-field">Body
                    <textarea
                      rows="5"
                      maxLength="4000"
                      value={template.body || ""}
                      onChange={(event) => updateWaTemplate(key, "body", event.target.value)}
                    />
                  </label>

                  <button
                    type="button"
                    className="small-button"
                    onClick={() =>
                      updateWaTemplate(key, "body", WHATSAPP_TEMPLATES[key]?.body || template.body)
                    }
                  >
                    Restore default body
                  </button>
                </details>
              ))}
            </div>

            <button
              type="button"
              className="small-button"
              onClick={saveWhatsApp}
              disabled={waSaving}
            >
              {waSaving ? "Saving…" : "Save WhatsApp settings"}
            </button>
          </>
        )}
      </section>

      <section className="admin-card">
        <h2>
          WhatsApp outbox
          <small>
            {waStats.total || 0} total · {waStats.sent || 0} sent · {waStats.failed || 0} failed ·{" "}
            {waStats.skipped || 0} skipped
          </small>
        </h2>

        {waOutbox.length === 0 ? (
          <p className="admin-empty">No WhatsApp message has been queued yet.</p>
        ) : (
          <div className="admin-table-wrap">
            <table>
              <thead>
                <tr>
                  <th>To</th>
                  <th>Template</th>
                  <th>Complaint</th>
                  <th>Status</th>
                  <th>Attempts</th>
                  <th>Created</th>
                </tr>
              </thead>
              <tbody>
                {waOutbox.map((item) => (
                  <tr key={item.id}>
                    <td>{item.to}</td>
                    <td>{WHATSAPP_TEMPLATES[item.templateKey]?.label || item.templateKey}</td>
                    <td>{item.complaintId ? `#${String(item.complaintId).slice(-6)}` : "—"}</td>
                    <td title={item.error || ""}>{item.status}</td>
                    <td>{item.attempts || 0}</td>
                    <td>{formatDateTime(item.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <p className="admin-note">
        Turning off registrations hides the public sign-up form but does not affect
        existing accounts. The SLA is shown in analytics and used to flag overdue reports.
      </p>
    </>
  );
}
