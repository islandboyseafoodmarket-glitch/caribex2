"use client";

import React, { useState, useMemo } from "react";

import { Camera, Eye, PackageOpen } from "lucide-react";
import { SHIPMENT_STAGE_COLORS, tabColorStyle } from "../lib/shipment-colors";

type PickupPackage = {
  id: string;
  tracking: string;
  containerCode?: string | null;
  estado?: string | null;
  clienteNombre?: string | null;
  numeroCliente?: number | null;
};

type PickupProps = {
  isEs: boolean;
  packages: PickupPackage[];
  onScanPickup: () => void;
  onView: (pkg: PickupPackage) => void;
};

const PickupStage: React.FC<PickupProps> = ({ isEs, packages, onScanPickup, onView }) => {
  const [search, setSearch] = useState("");

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    if (!term) return packages;

    return packages.filter((pkg) => [
      pkg.tracking,
      pkg.containerCode,
      pkg.clienteNombre,
      pkg.numeroCliente == null ? "" : String(pkg.numeroCliente),
    ].some((value) => String(value || "").toLowerCase().includes(term)));
  }, [packages, search]);

  return (
    <>
      <header className="ga-state-card-header">
        <div className="ga-state-title-row" style={{ justifyContent: "space-between", alignItems: "center" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "0.75rem" }}>
            <span className="ga-state-header-icon"><PackageOpen size={18} /></span>
            <div>
              <h2 className="ga-state-title">{isEs ? "Disponible para retiro" : "Ready for Pickup"}</h2>
              <p className="ga-state-subtitle">
                {isEs ? `${filtered.length} envíos disponibles` : `${filtered.length} available shipments`}
              </p>
            </div>
          </div>

          <div className="ga-search-bar" style={{ maxWidth: 320 }}>
            <input
              type="text"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder={isEs ? "Buscar por cliente, tracking o contenedor…" : "Search customer, tracking, or container…"}
              aria-label={isEs ? "Buscar envíos disponibles para retiro" : "Search available pickup shipments"}
            />
          </div>

          <button type="button" className="ga-primary-button" onClick={onScanPickup}>
            <Camera size={14} />
            <span>{isEs ? "Escanear retiro" : "Scan pickup"}</span>
          </button>
        </div>
      </header>

      {filtered.length > 0 ? (
        <div className="ga-table-card">
          <table className="ga-table">
            <thead>
              <tr>
                <th>{isEs ? "Cliente" : "Customer"}</th>
                <th>Tracking</th>
                <th>{isEs ? "Contenedor" : "Container"}</th>
                <th>{isEs ? "Estado" : "Status"}</th>
                <th className="ga-table-col-actions">{isEs ? "Detalles" : "Details"}</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((pkg) => (
                <tr key={pkg.id} className="ga-table-row">
                  <td className="ga-table-text">
                    <strong>{pkg.clienteNombre || (isEs ? "Cliente sin nombre" : "Unnamed customer")}</strong>
                    <span style={{ display: "block", marginTop: 3, color: "#64748b", fontSize: "0.8rem" }}>
                      {isEs ? "Cuenta" : "Account"} #{pkg.numeroCliente ?? "—"}
                    </span>
                  </td>
                  <td className="ga-table-tracking">{pkg.tracking || "—"}</td>
                  <td className="ga-table-text">{pkg.containerCode || (isEs ? "Sin contenedor" : "No container")}</td>
                  <td className="ga-table-text">
                    <span className="ga-stage-status" style={tabColorStyle(SHIPMENT_STAGE_COLORS.UNLOADED)}>
                      {isEs ? "Listo para retiro" : "Ready for pickup"}
                    </span>
                  </td>
                  <td className="ga-table-actions">
                    <button
                      type="button"
                      className="ga-icon-button"
                      title={isEs ? "Ver detalles del envío" : "View shipment details"}
                      aria-label={`${isEs ? "Ver detalles de" : "View details for"} ${pkg.tracking}`}
                      onClick={() => onView(pkg)}
                    >
                      <Eye size={16} />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="ga-empty-state">
          <div className="ga-empty-icon"><PackageOpen size={24} /></div>
          <p className="ga-empty-title">
            {search.trim()
              ? (isEs ? "No hay envíos disponibles que coincidan con la búsqueda" : "No available shipments match your search")
              : (isEs ? "No hay envíos disponibles para retiro" : "No shipments are currently available for pickup")}
          </p>
        </div>
      )}
    </>
  );
};

export default PickupStage;
