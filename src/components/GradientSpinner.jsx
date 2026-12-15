import React from "react";
import "./Loading.css";

export default function GradientSpinner({ size = "medium", className = "" }) {
  const sizeClass = ["xsmall", "small", "medium", "large", "module"].includes(size)
    ? ` erp-gradient-spinner--${size}`
    : "";
  return (
    <span
      className={`erp-gradient-spinner${sizeClass}${className ? ` ${className}` : ""}`}
      role="status"
      aria-label="Loading"
      aria-hidden="false"
    />
  );
}
