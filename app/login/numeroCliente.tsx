"use client";
import React, { useState, useRef } from 'react';
import { useRouter } from "next/navigation";

import { useTranslation } from "react-i18next";
import { supabase } from "../../lib/supabaseClient";
import {
  REFERRAL_SOURCE_LABELS,
  REFERRAL_SOURCE_VALUES,
  referralSourceNeedsDetails,
} from "../../lib/referral-source";
import PhoneCountryField from "../../components/PhoneCountryField";
import { customerAgreementSections } from "../legal/LegalDocument";
import { CUSTOMER_ACCOUNT_TYPES } from "../../lib/customer-account-type";

/**
 * App Component
 * Registro con formulario estilizado y Modal de Acuerdo íntegro.
 * Se ha corregido el tamaño del checkbox para que sea proporcional.
 */
export default function App() {
  const router = useRouter();
  const { i18n } = useTranslation();
  const isEn = i18n.language.startsWith("en");
  const [showModal, setShowModal] = useState(false);
  // Ya no usamos el modal ni la tarjeta de n\u00famero de cliente; ahora se env\u00eda por correo.
  const [showDuplicateModal, setShowDuplicateModal] = useState(false);
  const [duplicateEmail, setDuplicateEmail] = useState<string | null>(null);

  const [formData, setFormData] = useState({
    nombre: '',
    email: '',
    telefono: '',
    puerto: '',
    aceptaTerminos: false,
    tipoCuenta: '',
    heardAboutUs: '',
    heardAboutUsDetails: '',
  });

  const handleChange = (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
    const target = e.target as HTMLInputElement | HTMLSelectElement;
    const { name, value } = target;
    const isCheckbox = (target as HTMLInputElement).type === 'checkbox';
    const checked = isCheckbox ? (target as HTMLInputElement).checked : undefined;

    setFormData(prev => ({
      ...prev,
      [name]: isCheckbox ? checked : value,
      ...(name === "heardAboutUs" && !referralSourceNeedsDetails(value)
        ? { heardAboutUsDetails: "" }
        : {}),
    }));
  };

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!formData.heardAboutUs) {
      alert(
        isEn
          ? "Please tell us how you heard about Caribex Logistics Group."
          : "Por favor, indíquenos cómo se enteró de Caribex Logistics Group."
      );
      return;
    }

    if (!formData.aceptaTerminos) {
      alert(
        isEn
          ? "Please accept the Customer Service Agreement."
          : "Por favor, acepta el Acuerdo de Servicio al Cliente."
      );
      return;
    }

    // 0) Verificar que no exista un cliente con ese email
    const { data: existingClient, error: existingError } = await supabase
      .from("numero_cliente")
      .select("id")
      .eq("email", formData.email)
      .maybeSingle();

    if (existingError) {
      alert(
        (isEn ? "Error validating email: " : "Error validando el email: ") +
          existingError.message
      );
      return;
    }

    if (existingClient) {
      setDuplicateEmail(formData.email);
      setShowDuplicateModal(true);
      return;
    }

    const accountResponse = await fetch("/api/customer-accounts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(formData),
    });
    const accountResult = await accountResponse.json();
    if (!accountResponse.ok) {
      alert((isEn ? "Error while registering client: " : "Error al registrar cliente: ") + (accountResult.error || "Unknown error"));
      return;
    }
    const numeroDisplay = `${(formData.puerto?.[0] || "X").toUpperCase()}-${accountResult.accountNumber}`;

    // Enviar correo al cliente con su n\u00famero de cliente
    try {
      const resp = await fetch("/api/send-client-number", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          to: formData.email,
          name: formData.nombre,
          phone: formData.telefono,
          port: formData.puerto,
          accountType: formData.tipoCuenta,
          clientNumberDisplay: numeroDisplay,
          initialPassword: accountResult.initialPassword,
          portalUrl: `${window.location.origin}/portal/login`,
        }),
      });

      if (!resp.ok) {
        console.error("Failed to send client number email", await resp.text());
      }
    } catch (err) {
      console.error("Error calling /api/send-client-number", err);
    }

    alert(
      isEn
        ? `Your client number has been sent to your email. Your initial password is Caribex${accountResult.accountNumber}. Change it after your first login.`
        : `Tu número de cliente ha sido enviado a tu correo. Tu contraseña inicial es Caribex${accountResult.accountNumber}. Cámbiala después de iniciar sesión.`,
    );

    setFormData({
      nombre: "",
      email: "",
      telefono: "",
      puerto: "",
      aceptaTerminos: false,
      tipoCuenta: "",
      heardAboutUs: "",
      heardAboutUsDetails: "",
    });
  };

  const toggleModal = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.preventDefault();
    setShowModal(!showModal);
  };

  const handleBack = () => {
    router.push("/");
  };

  return (
    <div className="container">
      <div className="registration-card">

        <header className="header">
          <h1 className="main-title">
            {isEn ? "Registration" : "Registro"}
          </h1>
        </header>

        <main className="content">
          <section className="section-intro">
            <h2>{isEn ? "Quick registration" : "Registro rápido"}</h2>
            <p>
              {isEn
                ? "Only the required fields to get started"
                : "Solo los campos requeridos para empezar"}
            </p>
          </section>

          <form onSubmit={handleSubmit} className="registration-form grid-form">
            <div className="form-group full-width">
              <label>{isEn ? "FULL NAME *" : "NOMBRE COMPLETO *"}</label>
              <input
                type="text"
                name="nombre"
                placeholder={isEn ? "John Doe" : "John Doe"}
                value={formData.nombre}
                onChange={handleChange}
                required
              />
            </div>

            <div className="form-group">
              <label>
                {isEn
                  ? "EMAIL ADDRESS *"
                  : "DIRECCIÓN DE CORREO ELECTRÓNICO *"}
              </label>
              <input
                type="email"
                name="email"
                placeholder={isEn ? "john@example.com" : "john@example.com"}
                value={formData.email}
                onChange={handleChange}
                required
              />
            </div>

            <div className="form-group">
              <PhoneCountryField
                name="telefono"
                label={isEn ? "PHONE NUMBER" : "NÚMERO DE TELÉFONO"}
                required
                isEn={isEn}
                value={formData.telefono}
                onChange={(telefono) => setFormData((prev) => ({ ...prev, telefono }))}
              />
            </div>

            <div className="form-group">
              <label>
                {isEn
                  ? "PORT/SHIPPING LOCATION *"
                  : "PUERTO/UBICACIÓN DE ENVÍO *"}
              </label>
              <select name="puerto" value={formData.puerto} onChange={handleChange} required>
                <option value="">
                  {isEn ? "Select your port" : "Seleccione su puerto"}
                </option>
                <option value="roatan">Roatán</option>
                <option value="utila">Utila</option>
                <option value="guanaja">Guanaja</option>
                <option value="trujillo">Trujillo</option>
                <option value="la-ceiba">La Ceiba</option>
                <option value="tegucigalpa">Tegucigalpa</option>
                <option value="san-pedro-sula">San Pedro Sula</option>
                <option value="puerto-lempira">Puerto Lempira</option>
              </select>
            </div>

            <div className="terms-container full-width">
              <div className="checkbox-wrapper">
                <input
                  type="checkbox"
                  id="terms"
                  name="aceptaTerminos"
                  checked={formData.aceptaTerminos}
                  onChange={handleChange}
                />
              </div>
              <label htmlFor="terms" className="terms-label">
                <strong>
                  {isEn
                    ? "I accept the Customer Service Agreement and Terms of Service *"
                    : "Acepto el Acuerdo de Servicio al Cliente y los Términos de Servicio *"}
                </strong>
                <p>
                  {isEn
                    ? "By registering, you accept one combined agreement covering website use, shipment services, rates, payment, storage, and related conditions."
                    : "Al registrarse, usted acepta un solo acuerdo combinado sobre el uso del sitio, los servicios de envío, las tarifas, los pagos, el almacenamiento y las condiciones relacionadas."}
                  <button type="button" onClick={toggleModal} className="link-btn">
                    {isEn ? "View full agreement" : "Ver el acuerdo completo"}
                  </button>
                </p>
              </label>
            </div>

            <div className="form-group">
              <label>{isEn ? "Account type *" : "Tipo de cuenta *"}</label>
              <select name="tipoCuenta" value={formData.tipoCuenta} onChange={handleChange} required>
                <option value="">{isEn ? "Select account type" : "Seleccione el tipo de cuenta"}</option>
                {CUSTOMER_ACCOUNT_TYPES.map((type) => (
                  <option key={type.value} value={type.value}>
                    {isEn ? type.labelEn : type.labelEs}
                  </option>
                ))}
              </select>
            </div>

            <fieldset className="form-group full-width referral-group" aria-describedby="heard-about-us-help" aria-required="true">
              <legend className="referral-legend">
                {isEn ? "How did you hear about us? *" : "¿Cómo se enteró de nosotros? *"}
              </legend>
              <p id="heard-about-us-help" className="referral-help">
                {isEn
                  ? "Choose one option to continue."
                  : "Seleccione una opción para continuar."}
              </p>
              <div className="referral-options">
                {REFERRAL_SOURCE_VALUES.map((source) => (
                  <label
                    key={source}
                    className={`referral-option${formData.heardAboutUs === source ? " is-selected" : ""}`}
                  >
                    <input
                      type="radio"
                      name="heardAboutUs"
                      value={source}
                      checked={formData.heardAboutUs === source}
                      onChange={handleChange}
                    />
                    <span>{REFERRAL_SOURCE_LABELS[source][isEn ? "en" : "es"]}</span>
                  </label>
                ))}
              </div>
            </fieldset>

            {referralSourceNeedsDetails(formData.heardAboutUs) && (
              <div className="form-group full-width">
                <label htmlFor="heard-about-us-details">
                  {formData.heardAboutUs === "friend_family"
                    ? (isEn
                      ? "Friend or family member's name (optional)"
                      : "Nombre del amigo o familiar (opcional)")
                    : (isEn
                      ? "Referral name or other detail (optional)"
                      : "Nombre de referencia u otro detalle (opcional)")}
                </label>
                <input
                  id="heard-about-us-details"
                  type="text"
                  name="heardAboutUsDetails"
                  value={formData.heardAboutUsDetails}
                  onChange={handleChange}
                  maxLength={180}
                  placeholder={formData.heardAboutUs === "friend_family"
                    ? (isEn ? "Optional — enter their name" : "Opcional — escriba su nombre")
                    : (isEn ? "Optional — up to 180 characters" : "Opcional — hasta 180 caracteres")}
                />
              </div>
            )}

            <div className="form-actions full-width">
              <button type="submit" className="submit-btn">
                {isEn
                  ? "Get my client number"
                  : "Obtener mi número de cliente"}
              </button>
              <button type="button" className="back-button" onClick={handleBack}>
                {isEn ? "← Back to home" : "← Volver al inicio"}
              </button>
            </div>
          </form>

          <section className="section-footer">
          </section>
        </main>
      </div>

      {showModal && (
        <div className="modal-overlay" role="dialog" aria-modal="true">
          <div className="modal-content">
            <header className="modal-header">
              <h2>{isEn ? "Customer Service Agreement and Terms of Service" : "Acuerdo de Servicio al Cliente y Términos de Servicio"}</h2>
            </header>
            <section className="modal-body">
              <div
                style={{
                  maxHeight: "60vh",
                  overflowY: "auto",
                  fontSize: "1rem",
                  lineHeight: 1.5,
                  whiteSpace: "pre-line",
                  padding: "12px 16px",
                  borderRadius: "8px",
                  backgroundColor: "#f9fafb",
                  border: "1px solid #e5e7eb",
                  textAlign: "left",
                }}
              >
                <p style={{ marginTop: 0, fontWeight: 700 }}>
                  {isEn ? "Effective date: December 5, 2026" : "Fecha de vigencia: 5 de diciembre de 2026"}
                </p>
                {customerAgreementSections.map((section) => (
                  <section key={section.en} style={{ marginBottom: "1.5rem", paddingBottom: "1.25rem", borderBottom: "1px solid #e5e7eb" }}>
                    <h3 style={{ margin: "0 0 0.55rem", fontSize: "1.08rem", lineHeight: 1.35 }}>
                      {isEn ? section.en : section.es}
                    </h3>
                    <p style={{ margin: 0, lineHeight: 1.7 }}>
                      {isEn ? section.bodyEn : section.bodyEs}
                    </p>
                  </section>
                ))}
              </div>
            </section>
            <footer
              className="modal-footer"
              style={{
                padding: "12px 20px 16px",
                display: "flex",
                justifyContent: "flex-end",
              }}
            >
              <button
                type="button"
                className="primary-button"
                style={{
                  padding: "8px 20px",
                  borderRadius: "999px",
                  backgroundColor: "#2563eb",
                  color: "#ffffff",
                  border: "none",
                  fontSize: "1rem",
                  fontWeight: 500,
                  cursor: "pointer",
                }}
                onClick={toggleModal}
              >
                {isEn ? "Close" : "Cerrar"}
              </button>
            </footer>
          </div>
        </div>
      )}
      <style suppressHydrationWarning>{`
        :root {
          --primary-blue: #2563eb;
          --bg-light: #f3f6f9;
          --border-color: #e2e8f0;
          --text-dark: #1e293b;
          --text-muted: #64748b;
          --accent-yellow: #fffdf0;
          --accent-yellow-border: #fef3c7;
          --indigo-btn: #7c83fd;
        }

        body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background-color: var(--bg-light); color: var(--text-dark); }
        .container { display: flex; justify-content: center; align-items: flex-start; min-height: 100vh; padding: 24px 24px 32px; }
        .registration-card { background: white; width: 100%; max-width: 760px; border-radius: 12px; border: 2px solid #003366; overflow: hidden; box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.1); font-size: 1rem; }
        .header { padding: 40px 20px 20px; text-align: center; border-bottom: 1px solid #f1f5f9; }
        .main-title { margin: 0; font-size: 28px; font-weight: 800; }
        .sub-title { color: var(--text-muted); font-size: 16px; margin: 5px 0 0; }

        .content { padding: 24px 32px 8px; }
        .section-intro h2, .section-intro p { font-size: 1rem; }

        .registration-form {
          display: grid;
          grid-template-columns: 1fr;
          gap: 16px 20px;
        }

        .registration-form .full-width {
          grid-column: 1 / -1;
        }

        .form-group { margin-bottom: 0; }
        .form-group label { display: block; font-size: 1rem; font-weight: 800; color: #475569; margin-bottom: 8px; letter-spacing: 0.05em; }
        
        .registration-card input, .registration-card select, .registration-card select option { width: 100%; padding: 12px; border: 1px solid var(--border-color); border-radius: 8px; font-size: 1rem; box-sizing: border-box; }
        .referral-group { min-width: 0; margin: 0; padding: 0; border: 0; }
        .referral-legend { display: block; width: 100%; margin: 0 0 5px; padding: 0; color: #475569; font-size: 1rem; font-weight: 800; letter-spacing: 0.02em; }
        .referral-help { margin: 0 0 10px; color: #64748b; font-size: 0.9rem; }
        .referral-options { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
        .referral-option { display: flex !important; min-height: 44px; align-items: center; gap: 10px; margin: 0 !important; padding: 9px 12px; border: 1px solid #d5e0eb; border-radius: 8px; background: #ffffff; color: #334155 !important; font-size: 0.95rem !important; font-weight: 600 !important; letter-spacing: normal !important; line-height: 1.3; cursor: pointer; transition: background 150ms ease, border-color 150ms ease, box-shadow 150ms ease; }
        .referral-option:hover { border-color: #93c5fd; background: #f8fbff; }
        .referral-option.is-selected { border-color: #2563eb; background: #eff6ff; box-shadow: 0 0 0 1px rgba(37, 99, 235, 0.16); }
        .registration-card .referral-option input[type="radio"] { width: 18px; height: 18px; flex: 0 0 18px; margin: 0; padding: 0; accent-color: #2563eb; }
        .referral-option:focus-within { outline: 2px solid #93c5fd; outline-offset: 2px; }
        .input-with-button { display: flex; gap: 10px; }
        .inline-btn { background: #f8fafc; border: 1px solid var(--border-color); border-radius: 8px; padding: 0 20px; color: var(--text-muted); cursor: pointer; font-size: 1rem; }

        .terms-container {
          display: flex;
          align-items: flex-start;
          gap: 10px;
        }

        .checkbox-wrapper {
          margin-top: 4px;
        }

        .terms-label, .terms-label p, .form-help-text { font-size: 1rem; }
        .terms-label p { margin: 4px 0 0; color: #64748b; }

        .link-btn { background: none; border: none; color: var(--primary-blue); font-weight: bold; cursor: pointer; padding: 0; text-decoration: underline; font-size: 1rem; display: inline-block; margin-top: 4px; }
        
        .form-actions { margin-top: 0; margin-bottom: 0; display: flex; flex-direction: column; align-items: flex-start; gap: 10px; }
        .submit-btn { width: 100%; background: var(--indigo-btn); color: white; border: none; padding: 12px; border-radius: 8px; font-size: 1rem; font-weight: 600; cursor: pointer; }

        .back-button {
          background: #eef2ff;
          border: 1px solid #c7d2fe;
          color: var(--primary-blue);
          font-size: 1rem;
          font-weight: 500;
          cursor: pointer;
          padding: 8px 16px;
          border-radius: 999px;
          display: inline-flex;
          align-items: center;
          gap: 6px;
        }

        .back-button:hover {
          background: #e0e7ff;
        }

        .footer-links { text-align: center; margin-top: 25px; font-size: 14px; color: var(--text-muted); }
        .link { color: var(--primary-blue); text-decoration: none; font-weight: 500; }

        /* MODAL STYLES */
        .modal-overlay {
          position: fixed;
          inset: 0;
          width: 100%;
          height: 100%;
          background: rgba(15, 23, 42, 0.65);
          display: flex;
          justify-content: center;
          align-items: center;
          z-index: 1000;
          padding: 20px;
        }

        .duplicate-modal {
          background: #ffffff;
          border-radius: 14px;
          padding: 30px;
          max-width: 420px;
          width: 100%;
          text-align: center;
          display: flex;
          flex-direction: column;
          gap: 16px;
          box-shadow: 0 18px 45px rgba(0, 0, 0, 0.18);
        }

        .duplicate-modal h3 {
          margin: 0;
          font-size: 1rem;
          color: #111827;
        }

        .duplicate-modal p {
          margin: 0;
          color: #475569;
          font-size: 1rem;
        }

        .modal-content {
          background: #ffffff;
          border-radius: 14px;
          box-shadow: 0 22px 45px rgba(15, 23, 42, 0.35);
          max-width: 960px;
          width: 100%;
          max-height: 90vh;
          display: flex;
          flex-direction: column;
          overflow: hidden;
        }

        .modal-header {
          padding: 16px 24px;
          border-bottom: 1px solid #e5e7eb;
          display: flex;
          justify-content: space-between;
          align-items: center;
          gap: 12px;
        }

        .modal-header-left {
          display: flex;
          align-items: center;
          gap: 10px;
        }

        .doc-icon {
          width: 32px;
          height: 32px;
          border-radius: 999px;
          background: #eff6ff;
          display: flex;
          align-items: center;
          justify-content: center;
        }

        .modal-header h3 {
          margin: 0;
          font-size: 1rem;
        }

        .modal-header h2 { font-size: 1rem; }

        .version {
          margin: 2px 0 0;
          font-size: 0.75rem;
          color: #6b7280;
        }

        .close-x {
          background: transparent;
          border: none;
          font-size: 1.4rem;
          cursor: pointer;
          color: #9ca3af;
        }

        .modal-body {
          padding: 14px 0 16px;
          overflow-y: auto;
        }

        .download-bar {
          padding: 0 24px 8px;
          border-bottom: 1px solid #e5e7eb;
          display: flex;
          justify-content: flex-end;
        }

        .download-btn {
          border-radius: 999px;
          border: 1px solid #e5e7eb;
          background: #f9fafb;
          padding: 6px 14px;
          font-size: 0.8rem;
          cursor: pointer;
        }

        .agreement-text {
          padding: 18px 24px 24px;
          font-size: 0.85rem;
          line-height: 1.6;
          color: #111827;
        }

        .center-text {
          text-align: center;
          margin-bottom: 16px;
        }

        /* Modal número de cliente: tarjeta como la imagen de referencia */
        .numero-modal-wrapper {
          background: #edf2f7;
          padding: 24px;
          border-radius: 12px;
          box-shadow: 0 18px 40px rgba(15,23,42,0.35);
          max-width: 640px;
          width: 100%;
        }

        .numero-card-preview {
          background: transparent;
          padding: 12px;
        }

        .numero-card {
          background: #ffffff;
          border-radius: 24px;
          border: 3px solid #020617;
          padding: 40px 56px 36px;
        }

        .numero-card-title {
          margin: 0 0 28px;
          font-size: 26px;
          font-weight: 800;
          color: #020617;
        }

        .numero-card-subtitle {
          margin: 0 0 10px;
          font-size: 15px;
          color: #1f2937;
        }

        .numero-card-value {
          margin: 0 0 32px;
          font-size: 40px;
          font-weight: 800;
          letter-spacing: 0.08em;
          color: #2563eb;
        }

        .numero-card-footnote {
          margin: 0;
          font-size: 13px;
          color: #6b7280;
        }

        .numero-modal-actions {
          margin-top: 18px;
          display: flex;
          justify-content: flex-end;
          gap: 10px;
        }

        .primary-btn,
        .secondary-btn {
          border-radius: 999px;
          padding: 8px 18px;
          font-size: 13px;
          font-weight: 600;
          cursor: pointer;
          border: 1px solid transparent;
          white-space: nowrap;
        }

        .primary-btn {
          background: #4f46e5;
          color: #ffffff;
          border-color: #4f46e5;
        }

        .primary-btn:hover {
          background: #4338ca;
          border-color: #4338ca;
        }

        .secondary-btn {
          background: #ffffff;
          color: #64748b;
          border-color: #e2e8f0;
        }

        .secondary-btn:hover {
          background: #f8fafc;
        }

        .questions-section { margin-top: 30px; padding: 15px; background: #f8fafc; border-radius: 6px; }
        .agreement-footer-line { margin-top: 40px; padding-top: 20px; border-top: 1px solid #eee; font-size: 13px; color: #475569; }
        .company-name-footer { margin-top: 5px; color: #94a3b8; }
        
        @media (min-width: 768px) {
          .registration-form {
            grid-template-columns: repeat(2, minmax(0, 1fr));
          }
        }

        @media (max-width: 600px) {
          .modal-content { width: 100%; height: 100%; border-radius: 0; }
          .agreement-text { padding: 20px; margin: 10px; }
          .numero-card { padding: 28px 24px 26px; }
          .numero-card-title { font-size: 22px; }
          .numero-card-value { font-size: 32px; }
          .referral-options { grid-template-columns: minmax(0, 1fr); }
        }
      `}</style>
    </div>
  );
}
