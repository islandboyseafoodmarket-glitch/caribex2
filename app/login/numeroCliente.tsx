"use client";
import React, { useState, useRef } from 'react';
import Image from "next/image";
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
        isEn
          ? "We could not verify your registration details. Please try again later."
          : "No pudimos verificar tus datos de registro. Inténtalo más tarde."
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
    // El servidor envía el enlace de un solo uso; el navegador nunca recibe credenciales.
    alert(
      accountResult.setupEmailStatus === "sent"
        ? (isEn
          ? `Your account #${accountResult.accountNumber} was created. Check your email for the single-use link to set your password.`
          : `Tu cuenta #${accountResult.accountNumber} fue creada. Revisa tu correo para crear tu contraseña con el enlace de un solo uso.`)
        : (isEn
          ? `Your account #${accountResult.accountNumber} was created, but the setup email could not be sent. Use password recovery or contact an administrator. Do not register again.`
          : `Tu cuenta #${accountResult.accountNumber} fue creada, pero no se pudo enviar el correo. Usa la recuperación de contraseña o contacta a un administrador. No te registres de nuevo.`),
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
      <div className="registration-layout">
        <aside className="registration-guide" aria-labelledby="registration-guide-title">
          <span className="registration-guide-kicker">
            {isEn ? "GETTING STARTED" : "PARA COMENZAR"}
          </span>
          <h2 id="registration-guide-title">
            {isEn ? "Complete your registration" : "Completa tu registro"}
          </h2>
          <p>
            {isEn
              ? "Enter your details, choose where you want to receive your packages, then select the type of account you’d like to open."
              : "Ingresa tus datos, selecciona el lugar donde recibirás tus encomiendas y después elige el tipo de cuenta que deseas abrir."}
          </p>
          <div className="registration-guide-list" aria-label={isEn ? "Signup checklist" : "Lista para registrarte"}>
            <div><span>01</span><strong>{isEn ? "Your full name, phone number, and email address" : "Tu nombre completo, número de teléfono y dirección de correo electrónico"}</strong></div>
            <div><span>02</span><strong>{isEn ? "Choose your delivery location" : "Elige tu lugar de entrega"}</strong></div>
            <div><span>03</span><strong>{isEn ? "Choose the account type you want to open" : "Elige el tipo de cuenta que deseas abrir"}</strong></div>
          </div>
          <p style={{ marginTop: 18 }}>
            {isEn
              ? "Once your account is created, you’ll receive an email confirming your account number, with a single-use link to set your password and access the customer portal. After setting your password, sign in with your registered email."
              : "Una vez creada tu cuenta, recibirás un correo que confirma tu número de cuenta e incluye un enlace de un solo uso para crear tu contraseña y acceder al portal de clientes. Después de crear tu contraseña, inicia sesión con tu correo registrado."}
          </p>
        </aside>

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

      <aside className="shopping-inspiration" aria-labelledby="shopping-inspiration-title">
        <div className="shopping-inspiration-art">
          <Image
            src="/caribex-online-shopping.webp"
            alt={isEn
              ? "Online shopping bags and parcels ready to ship with Caribex"
              : "Bolsas de compras en línea y paquetes listos para enviar con Caribex"}
            width={640}
            height={480}
            className="shopping-inspiration-image"
            priority
            sizes="(max-width: 980px) 90vw, 340px"
          />
        </div>
        <div className="shopping-inspiration-copy">
          <span className="shopping-inspiration-kicker">
            {isEn ? "HOW IT WORKS" : "CÓMO FUNCIONA"}
          </span>
          <h2 id="shopping-inspiration-title">
            {isEn ? "Shop your favorite stores" : "Compra en tus tiendas favoritas"}
          </h2>
          <nav className="shopping-retailers" aria-label={isEn ? "Popular online stores" : "Tiendas en línea populares"}>
            {[
              { name: "Amazon", slug: "amazon", url: "https://www.amazon.com" },
              { name: "SHEIN", slug: "shein", url: "https://www.shein.com" },
              { name: "Victoria’s Secret", slug: "victorias-secret", url: "https://www.victoriassecret.com" },
              { name: "eBay", slug: "ebay", url: "https://www.ebay.com" },
              { name: "Walmart", slug: "walmart", url: "https://www.walmart.com" },
              { name: "Target", slug: "target", url: "https://www.target.com" },
              { name: "Temu", slug: "temu", url: "https://www.temu.com" },
            ].map((store) => (
              <a
                key={store.slug}
                href={store.url}
                target="_blank"
                rel="noopener noreferrer"
                className={`shopping-retailer${store.slug === "victorias-secret" ? " shopping-retailer-wide" : ""}`}
                aria-label={isEn ? `Shop at ${store.name} (opens in a new tab)` : `Comprar en ${store.name} (abre una pestaña nueva)`}
              >
                <Image src={`/retailers/${store.slug}.png`} alt="" width={24} height={24} className="shopping-retailer-icon" />
                <span>{store.name}</span>
              </a>
            ))}
          </nav>
          <p>
            {isEn
              ? "Follow these steps to have your parcels delivered and tracked."
              : "Sigue estos pasos para recibir y rastrear tus encomiendas."}
          </p>
          <div className="shopping-inspiration-steps" aria-label={isEn ? "How it works" : "Cómo funciona"}>
            <div><span>01</span><strong>{isEn ? "Add packages from your favorite store to your cart" : "Agrega al carrito tus paquetes de tu tienda favorita"}</strong></div>
            <div><span>02</span><strong>
              {isEn ? "Make sure you enter the correct Caribex shipping address:" : "Asegúrate de ingresar correctamente la dirección de envío de Caribex:"}
              <br />1092 NE Industrial Blvd
              <br />Jensen Beach, FL 34957
              <br />{isEn ? "United States" : "Estados Unidos"}
            </strong></div>
            <div><span>03</span><strong>{isEn ? "We receive and scan your parcel so you can track it in your portal" : "Recibimos y escaneamos tu encomienda para que puedas rastrearla desde tu portal"}</strong></div>
            <div><span>04</span><strong>{isEn ? "Once your parcel reaches your selected destination, we’ll email your invoice" : "Cuando tu encomienda llegue al destino que seleccionaste, te enviaremos tu factura por correo electrónico"}</strong></div>
            <div><span>05</span><strong>{isEn ? "For destinations other than Roatán, we’ll email your booking number once it is provided so you can claim your parcel" : "Para destinos distintos de Roatán, te enviaremos el número de reserva por correo electrónico una vez que sea proporcionado, para que puedas reclamar tu encomienda"}</strong></div>
          </div>
        </div>
      </aside>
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
          --primary-blue: #155eef;
          --bg-light: #eff7ff;
          --border-color: #cbdcf2;
          --text-dark: #172b4d;
          --text-muted: #5c6f91;
          --accent-yellow: #fff7df;
          --accent-yellow-border: #f5d978;
          --indigo-btn: #315ee8;
        }

        body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: radial-gradient(ellipse at 8% 8%, #d9f3ff 0, transparent 38%), radial-gradient(ellipse at 95% 92%, #ffe8df 0, transparent 34%), var(--bg-light); color: var(--text-dark); }
        .container { display: flex; justify-content: center; align-items: flex-start; min-height: 100vh; padding: 28px 24px 36px; box-sizing: border-box; }
        .registration-layout { display: grid; grid-template-columns: minmax(195px, 250px) 760px minmax(220px, 300px); align-items: start; justify-content: center; gap: 18px; width: 100%; max-width: 1440px; }
        .registration-card { background: white; width: 100%; max-width: none; border-radius: 20px; border: 1px solid #bfd7f7; overflow: hidden; box-shadow: 0 18px 50px rgba(31, 78, 145, 0.16); font-size: 1rem; }
        .header { padding: 27px 20px 23px; text-align: center; background: linear-gradient(115deg, #123d81 0%, #1669c7 58%, #23a9cf 100%); border-bottom: 4px solid #f3c548; }
        .main-title { margin: 0; color: white; font-size: 30px; font-weight: 800; letter-spacing: 0.01em; }
        .sub-title { color: var(--text-muted); font-size: 16px; margin: 5px 0 0; }

        .content { padding: 24px 28px 20px; background: linear-gradient(145deg, #f4fbff 0%, #f7f5ff 56%, #fff9ec 100%); }
        .section-intro { margin-bottom: 18px; padding: 16px 18px; border: 1px solid #b6e5f4; border-left: 5px solid #17a6c8; border-radius: 14px; background: linear-gradient(105deg, #e1f7ff 0%, #edf1ff 56%, #fff3d3 100%); }
        .section-intro h2 { margin: 0 0 4px; color: #174a94; font-size: 1.2rem; }
        .section-intro p { margin: 0; color: #536a8b; font-size: 0.98rem; }

        .registration-form {
          display: grid;
          grid-template-columns: 1fr;
          gap: 16px 20px;
          padding: 18px;
          border: 1px solid #d2e2fa;
          border-radius: 16px;
          background: rgba(255, 255, 255, 0.9);
          box-shadow: 0 8px 24px rgba(33, 84, 154, 0.07);
        }

        .registration-form .full-width {
          grid-column: 1 / -1;
        }

        .form-group { margin-bottom: 0; }
        .form-group label { display: block; font-size: 0.94rem; font-weight: 800; color: #294c7c; margin-bottom: 8px; letter-spacing: 0.04em; }
        
        .registration-card input, .registration-card select, .registration-card select option { width: 100%; padding: 12px; border: 1px solid var(--border-color); border-radius: 9px; background-color: #fff; color: #172b4d; font-size: 1rem; box-sizing: border-box; transition: border-color 150ms ease, box-shadow 150ms ease; }
        .registration-card input:focus, .registration-card select:focus { outline: none; border-color: #2588d6; box-shadow: 0 0 0 3px rgba(37, 136, 214, 0.17); }
        .registration-card input[type="checkbox"], .registration-card input[type="radio"] { accent-color: #1676cf; }
        .referral-group { min-width: 0; margin: 0; padding: 0; border: 0; }
        .referral-legend { display: block; width: 100%; margin: 0 0 5px; padding: 0; color: #294c7c; font-size: 1rem; font-weight: 800; letter-spacing: 0.02em; }
        .referral-help { margin: 0 0 10px; color: #64748b; font-size: 0.9rem; }
        .referral-options { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
        .referral-option { display: flex !important; min-height: 44px; align-items: center; gap: 10px; margin: 0 !important; padding: 9px 12px; border: 1px solid #d5e0eb; border-radius: 8px; background: #ffffff; color: #334155 !important; font-size: 0.95rem !important; font-weight: 600 !important; letter-spacing: normal !important; line-height: 1.3; cursor: pointer; transition: background 150ms ease, border-color 150ms ease, box-shadow 150ms ease; }
        .referral-option:hover { border-color: #6bb8ed; background: #f1faff; }
        .referral-option.is-selected { border-color: #2588d6; background: linear-gradient(110deg, #e2f6ff, #eef0ff); box-shadow: 0 0 0 1px rgba(37, 99, 235, 0.16); }
        .registration-card .referral-option input[type="radio"] { width: 18px; height: 18px; flex: 0 0 18px; margin: 0; padding: 0; accent-color: #2563eb; }
        .referral-option:focus-within { outline: 2px solid #93c5fd; outline-offset: 2px; }
        .input-with-button { display: flex; gap: 10px; }
        .inline-btn { background: #f8fafc; border: 1px solid var(--border-color); border-radius: 8px; padding: 0 20px; color: var(--text-muted); cursor: pointer; font-size: 1rem; }

        .terms-container {
          display: flex;
          align-items: flex-start;
          gap: 10px;
          padding: 14px;
          border: 1px solid #f4d995;
          border-radius: 12px;
          background: linear-gradient(110deg, #fff9e8, #fff4ee);
        }

        .checkbox-wrapper {
          margin-top: 4px;
        }

        .terms-label, .terms-label p, .form-help-text { font-size: 1rem; }
        .terms-label p { margin: 4px 0 0; color: #64748b; }

        .link-btn { background: none; border: none; color: var(--primary-blue); font-weight: bold; cursor: pointer; padding: 0; text-decoration: underline; font-size: 1rem; display: inline-block; margin-top: 4px; }
        
        .form-actions { margin-top: 0; margin-bottom: 0; display: flex; flex-direction: column; align-items: flex-start; gap: 10px; }
        .submit-btn { width: 100%; background: linear-gradient(100deg, #155eef 0%, #375fe7 54%, #7450dd 100%); color: white; border: none; padding: 13px; border-radius: 10px; font-size: 1rem; font-weight: 700; cursor: pointer; box-shadow: 0 8px 18px rgba(47, 91, 213, 0.24); transition: transform 150ms ease, box-shadow 150ms ease; }
        .submit-btn:hover { transform: translateY(-1px); box-shadow: 0 11px 22px rgba(47, 91, 213, 0.3); }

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

        .registration-guide { position: sticky; top: 22px; overflow: hidden; padding: 20px 18px; border: 1px solid #f3d68d; border-radius: 22px; background: linear-gradient(150deg, #fff7df 0%, #fff2e7 56%, #edf6ff 100%); box-shadow: 0 16px 38px rgba(44, 78, 121, 0.12); }
        .registration-guide-kicker { display: inline-flex; margin-bottom: 11px; padding: 6px 10px; border-radius: 999px; background: #ffe7a6; color: #82520b; font-size: 0.68rem; font-weight: 900; letter-spacing: 0.08em; }
        .registration-guide h2 { margin: 0 0 10px; color: #174a82; font-size: 1.4rem; line-height: 1.18; }
        .registration-guide p { margin: 0; color: #536783; font-size: 0.9rem; line-height: 1.55; }
        .registration-guide-list { display: grid; gap: 12px; margin-top: 19px; }
        .registration-guide-list div { display: flex; align-items: flex-start; gap: 9px; color: #294c7c; font-size: 0.82rem; line-height: 1.35; }
        .registration-guide-list span { display: grid; flex: 0 0 27px; place-items: center; width: 27px; height: 27px; border-radius: 50%; background: #fff; color: #c27913; font-size: 0.68rem; font-weight: 900; box-shadow: 0 2px 6px rgba(112, 81, 21, 0.12); }
        .registration-guide-list strong { padding-top: 4px; font-weight: 700; }

        .shopping-inspiration { position: sticky; top: 22px; overflow: hidden; border: 1px solid rgba(255,255,255,0.8); border-radius: 24px; padding: 18px; background: linear-gradient(145deg, #dff7ff 0%, #e6edff 50%, #fff0d4 100%); box-shadow: 0 18px 45px rgba(29, 75, 137, 0.15); }
        .shopping-inspiration-art { display: grid; place-items: center; margin: -2px -2px 14px; padding: 8px; border-radius: 18px; background: rgba(255,255,255,0.7); }
        .shopping-inspiration-image { display: block; width: 100%; height: auto; object-fit: contain; border-radius: 12px; }
        .shopping-inspiration-copy { padding: 2px 4px 5px; }
        .shopping-inspiration-kicker { display: inline-flex; margin-bottom: 9px; padding: 6px 10px; border-radius: 999px; background: #d0f4f4; color: #086b82; font-size: 0.7rem; font-weight: 800; letter-spacing: 0.09em; }
        .shopping-inspiration h2 { margin: 0 0 10px; color: #163f7c; font-size: 1.55rem; line-height: 1.15; }
        .shopping-retailers { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; margin: 14px 0 18px; }
        .shopping-retailer { display: flex; align-items: center; gap: 8px; min-width: 0; min-height: 42px; padding: 8px 9px; border: 1px solid #d8e4f3; border-radius: 11px; background: #fff; color: #183e69; font-size: 0.82rem; font-weight: 750; text-decoration: none; box-shadow: 0 3px 8px rgba(29,75,137,0.05); transition: border-color 0.15s ease, box-shadow 0.15s ease; }
        .shopping-retailer:hover { border-color: #1973bd; box-shadow: 0 4px 12px rgba(29,75,137,0.12); }
        .shopping-retailer:focus-visible { outline: 3px solid #176fb6; outline-offset: 2px; }
        .shopping-retailer-wide { grid-column: 1 / -1; justify-content: center; }
        .shopping-retailer-icon { flex: 0 0 24px; width: 24px; height: 24px; object-fit: contain; border-radius: 4px; }
        .shopping-inspiration p { margin: 0; color: #435b7e; font-size: 0.96rem; line-height: 1.65; }
        .shopping-inspiration-steps { display: grid; gap: 9px; margin-top: 18px; }
        .shopping-inspiration-steps div { display: flex; align-items: center; gap: 10px; min-height: 36px; color: #294c7c; font-size: 0.88rem; line-height: 1.35; }
        .shopping-inspiration-steps span { display: grid; flex: 0 0 30px; place-items: center; width: 30px; height: 30px; border-radius: 50%; background: #fff; color: #176fb6; font-size: 0.72rem; font-weight: 900; box-shadow: 0 2px 6px rgba(32,82,143,0.12); }
        .shopping-inspiration-steps strong { font-weight: 700; }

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

        @media (max-width: 1260px) {
          .registration-layout { grid-template-columns: minmax(0, 760px); justify-content: center; }
          .registration-guide, .shopping-inspiration { position: static; }
          .shopping-inspiration { display: grid; grid-template-columns: minmax(180px, 0.85fr) minmax(0, 1.15fr); align-items: center; gap: 18px; }
          .shopping-inspiration-art { margin: 0; }
        }

        @media (max-width: 600px) {
          .container { padding: 12px 10px 24px; }
          .registration-layout { gap: 14px; }
          .registration-card { border-radius: 16px; }
          .header { padding: 23px 16px 19px; }
          .main-title { font-size: 26px; }
          .content { padding: 16px 12px 14px; }
          .registration-form { padding: 13px; gap: 14px; }
          .shopping-inspiration { grid-template-columns: 1fr; gap: 10px; padding: 14px; border-radius: 18px; }
          .shopping-inspiration-art { max-width: 340px; justify-self: center; }
          .shopping-inspiration-copy { padding: 0 3px 3px; }
          .shopping-inspiration h2 { font-size: 1.35rem; }
          .shopping-inspiration-steps { gap: 6px; margin-top: 12px; }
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
