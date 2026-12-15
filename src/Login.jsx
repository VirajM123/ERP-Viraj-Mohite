import React, { useRef, useState } from "react";
import { setCsrfToken } from "./api/client";
import {
  ArrowRight,
  Building2,
  CalendarDays,
  Cloud,
  Eye,
  EyeOff,
  Globe2,
  LockKeyhole,
  Mail,
  Monitor,
  Phone,
  Settings,
  Smartphone,
  UserRound,
} from "lucide-react";
import "./Login.css";
import ScreenLoading from "./components/ScreenLoading";
import loginLogo from "../assets/img/Login.ico";
import loginOfficeHero from "./assets/images/login-office-hero.png";
import { API_URL } from "./api/config";
import { businessDateIST } from "./utils/businessDate";
import { notifyLoadingEnd, notifyLoadingStart } from "./api/client";
import { appAlert } from "./components/dialogService";
import { isBusinessSuccessMessage } from "./components/successFeedback";

const alert = (message) => appAlert({ type: isBusinessSuccessMessage(message) ? "success" : "information", title: isBusinessSuccessMessage(message) ? "Successfully completed" : "Information", message: String(message || ""), confirmText: "OK" });


const getTodayDate = () => {
  return businessDateIST();
};

const indianStates = [
  "Andhra Pradesh",
  "Arunachal Pradesh",
  "Assam",
  "Bihar",
  "Chhattisgarh",
  "Goa",
  "Gujarat",
  "Haryana",
  "Himachal Pradesh",
  "Jharkhand",
  "Karnataka",
  "Kerala",
  "Madhya Pradesh",
  "Maharashtra",
  "Manipur",
  "Meghalaya",
  "Mizoram",
  "Nagaland",
  "Odisha",
  "Punjab",
  "Rajasthan",
  "Sikkim",
  "Tamil Nadu",
  "Telangana",
  "Tripura",
  "Uttar Pradesh",
  "Uttarakhand",
  "West Bengal",
  "Andaman and Nicobar Islands",
  "Chandigarh",
  "Dadra and Nagar Haveli and Daman and Diu",
  "Delhi",
  "Jammu and Kashmir",
  "Ladakh",
  "Lakshadweep",
  "Puducherry",
];

const countries = [
  "India",
  "United States",
  "United Kingdom",
  "United Arab Emirates",
  "Australia",
  "Canada",
  "China",
  "Germany",
  "France",
  "Italy",
  "Japan",
  "Nepal",
  "Sri Lanka",
  "Bangladesh",
  "Pakistan",
  "Singapore",
  "South Africa",
];

const emptyForm = {
  firmCode: "",
  firmName: "",
  firmId: "",
  address1: "",
  address2: "",
  city: "",
  pinCode: "",
  state: "",
  country: "India",
  phoneNo: "",
  mobileNo: "",
  tinNo: "",
  regNo: "",
  gstNo: "",
  drugLicNo: "",
  foodLicenceNo: "",
  distributorId: "",
  apiKey: "",
  email: "",
  userName: "",
  password: "",
  workingDate: getTodayDate(),
};

const Login = ({ onLoginSuccess }) => {
  const [mode, setMode] = useState("login");
  const [showPassword, setShowPassword] = useState(false);
  const [mfaChallenge, setMfaChallenge] = useState("");
  const [mfaSetupRequired, setMfaSetupRequired] = useState(false);
  const [mfaQr, setMfaQr] = useState("");
  const [mfaCode, setMfaCode] = useState("");
  const [mfaRecoveryCodes, setMfaRecoveryCodes] = useState([]);
  const [registeredFirms, setRegisteredFirms] = useState([]);
  const [firmsLoaded, setFirmsLoaded] = useState(false);
  const [loadingFirms, setLoadingFirms] = useState(false);
  const [isLoggingIn, setIsLoggingIn] = useState(false);
  const [isRegistering, setIsRegistering] = useState(false);
  const registeringRef = useRef(false);

  const loadRequestId = useRef(0);
  const loginLoaderRequestId = useRef(0);

  const [formData, setFormData] = useState({
    ...emptyForm,
    userName: "",
    password: "",
  });

  const threeColumnRowStyle = {
    display: "grid",
    gridTemplateColumns: "repeat(3, 1fr)",
    gap: "14px",
    alignItems: "end",
  };

  const clearFirmSelection = () => {
    setRegisteredFirms([]);
    setFirmsLoaded(false);
    setFormData((prev) => ({
      ...prev,
      firmName: "",
      firmId: "",
      firmCode: "",
      distributorId: "",
    }));
  };

  const loadUserFirms = async (showError = false) => {
    const requestId = ++loadRequestId.current;

    const userName = formData.userName.trim();
    const password = formData.password;

    if (!userName || !password) {
      clearFirmSelection();
      return [];
    }

    try {
      setLoadingFirms(true);

      let response;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        response = await fetch(`${API_URL}/login/firms`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            userName,
            password,
          }),
        });
        if (![502, 503, 504].includes(response.status) || attempt === 1) break;
        await new Promise(resolve => setTimeout(resolve, 250));
      }

      const result = await response.json();

      if (requestId !== loadRequestId.current) {
        return [];
      }

      if (!response.ok) {
        setRegisteredFirms([]);
        setFirmsLoaded(false);
        setFormData((prev) => ({
          ...prev,
          firmName: "",
          firmId: "",
          firmCode: "",
          distributorId: "",
        }));

        if (showError) {
          alert(result.message || "Invalid username or password");
        }

        return [];
      }

      const firms = result.firms || [];

      setRegisteredFirms(firms);
      setFirmsLoaded(true);

      if (firms.length === 1) {
        const firm = firms[0];

        setFormData((prev) => ({
          ...prev,
          firmName: firm.firmName || "",
          firmId: firm.firmId || "",
          firmCode: firm.firmCode || "",
          distributorId: firm.distributorId || "",
        }));
      } else {
        setFormData((prev) => ({
          ...prev,
          firmName: "",
          firmId: "",
          firmCode: "",
          distributorId: result.distributorId || "",
        }));
      }

      return firms;
    } catch (error) {
      if (requestId === loadRequestId.current) {
        setRegisteredFirms([]);
        setFirmsLoaded(false);
      }

      if (showError) {
        alert("Server not connected. Please check backend is running.");
      }

      console.error(error);
      return [];
    } finally {
      if (requestId === loadRequestId.current) {
        setLoadingFirms(false);
      }
    }
  };

  const handleChange = (e) => {
    const { name, value } = e.target;

    if ((name === "userName" || name === "password") && mode === "login") {
      clearFirmSelection();
    }

    if (name === "firmId" && mode === "login") {
      const selectedFirm = registeredFirms.find(
        (firm) => firm.firmId === value
      );

      setFormData((prev) => ({
        ...prev,
        firmId: selectedFirm ? selectedFirm.firmId : "",
        firmName: selectedFirm ? selectedFirm.firmName : "",
        firmCode: selectedFirm ? selectedFirm.firmCode : "",
        distributorId: selectedFirm ? selectedFirm.distributorId : "",
      }));

      return;
    }

    setFormData((prev) => ({ ...prev, [name]: value }));
  };

  const resetLoginForm = () => {
    setRegisteredFirms([]);
    setFirmsLoaded(false);

    setFormData({
      ...emptyForm,
      userName: "",
      password: "",
    });
  };

  const resetRegisterForm = () => {
    setRegisteredFirms([]);
    setFirmsLoaded(false);
    setFormData({ ...emptyForm });
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (isLoggingIn || registeringRef.current) return;
    if (mode === "login") setIsLoggingIn(true);
    if (mode === "register") {
      registeringRef.current = true;
      setIsRegistering(true);
    }

    let loadingRequestId = null;
    try {
      if (mode === "register") {
        const distributorData = {
          firmCode: formData.firmCode.trim(),
          firmName: formData.firmName.trim(),
          address1: formData.address1.trim(),
          address2: formData.address2.trim(),
          city: formData.city.trim(),
          pinCode: formData.pinCode.trim(),
          state: formData.state.trim(),
          country: formData.country.trim(),
          phoneNo: formData.phoneNo.trim(),
          mobileNo: formData.mobileNo.trim(),
          tinNo: formData.tinNo.trim(),
          regNo: formData.regNo.trim(),
          gstNo: formData.gstNo.trim(),
          drugLicNo: formData.drugLicNo.trim(),
          foodLicenceNo: formData.foodLicenceNo.trim(),
          distributorId: formData.distributorId.trim(),
          apiKey: formData.apiKey.trim(),
          email: formData.email.trim(),
          userName: formData.userName.trim(),
          password: formData.password,
        };

        const response = await fetch(`${API_URL}/register`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify(distributorData),
        });

        const result = await response.json();

        if (!response.ok) {
          alert(result.message || "Registration failed");
          return;
        }

        alert(result.message);

        setRegisteredFirms([]);
        setFirmsLoaded(false);
        setMode("login");
        setShowPassword(false);

        setFormData({
          ...emptyForm,
          userName: distributorData.userName,
          password: distributorData.password,
          workingDate: getTodayDate(),
        });

        return;
      }

      const userName = formData.userName.trim();

      if (!userName || !formData.password) {
        alert("Please enter username and password");
        return;
      }

      loadingRequestId = `login-submit-${++loginLoaderRequestId.current}`;
      notifyLoadingStart(loadingRequestId, "login");

      let firms = registeredFirms;

      if (!firmsLoaded || firms.length === 0) {
        firms = await loadUserFirms(true);
      }

      let selectedFirmId = formData.firmId;

      if (!selectedFirmId && firms.length === 1) {
        selectedFirmId = firms[0].firmId;
      }

      if (!selectedFirmId) {
        alert("Please select firm");
        return;
      }

      const response = await fetch(`${API_URL}/login`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-ERP-Browser": "1",
        },
        body: JSON.stringify({
          userName,
          password: formData.password,
          firmId: selectedFirmId,
        }),
      });

      const result = await response.json();
      if (!response.ok) {
        alert(result.message || "Login failed");
        return;
      }

      if (result.mfaRequired) {
        setMfaChallenge(result.challenge);
        setMfaSetupRequired(Boolean(result.mfaSetupRequired));
        if (result.mfaSetupRequired) {
          const setupResponse = await fetch(`${API_URL}/mfa/enroll`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ challenge: result.challenge }),
          });
          const setup = await setupResponse.json();
          if (!setupResponse.ok) throw new Error(setup.message || "MFA enrollment failed");
          setMfaQr(setup.qr || "");
        }
        return;
      }

      setCsrfToken(result.csrf);
      localStorage.setItem("distributorId", result.user.distributorId);
      localStorage.setItem("firmId", result.user.firmId);
      localStorage.setItem("firmCode", result.user.firmCode);
      localStorage.setItem("firmName", result.user.firmName);
      localStorage.setItem("userName", result.user.userName);
      localStorage.setItem("salesmanCode", result.user.salesmanCode || "");
      localStorage.setItem(
        "workingDate",
        formData.workingDate || getTodayDate()
      );
    const receivedRole = String(
  result?.user?.role || ""
)
  .trim()
  .toUpperCase();

if (!receivedRole) {
  alert(
    "User role was not received from the server."
  );

  return;
}

localStorage.setItem(
  "role",
  receivedRole
);

localStorage.setItem(
  "userSource",
  result?.user?.userSource || ""
);
localStorage.setItem(
  "userId",
  result.user.userId || result.user.userName
);
const loadMyPermissions = async (
    loginUser
) => {
    try {
        const response = await fetch(
            `${API_URL}/security-setup/my-permissions?distributorId=${loginUser.distributorId}&firmId=${loginUser.firmId}&userId=${
    loginUser.userId ||
    loginUser.userName
}&role=${loginUser.role}`
        );

        const result =
            await response.json();

        if (
            response.ok &&
            result.success
        ) {
            localStorage.setItem(
                "permissions",
                JSON.stringify(
                    result.permissions
                )
            );
        } else {
            localStorage.removeItem(
                "permissions"
            );
        }
    } catch (error) {
        console.error(
            "Permission Load Error:",
            error
        );

        localStorage.removeItem(
            "permissions"
        );
    }
};
await loadMyPermissions(
    result.user
);

      onLoginSuccess();
    } catch (error) {
      alert("Server not connected. Please check backend is running.");
      console.error(error);
    } finally {
      if (loadingRequestId !== null) notifyLoadingEnd(loadingRequestId);
      setIsLoggingIn(false);
      registeringRef.current = false;
      setIsRegistering(false);
    }
  };

  const submitMfa = async () => {
    if (!mfaChallenge || !mfaCode.trim()) return;
    setIsLoggingIn(true);
    try {
      if (mfaSetupRequired) {
        const response = await fetch(`${API_URL}/mfa/enroll/confirm`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-ERP-Browser": "1" },
          credentials: "include",
          body: JSON.stringify({ challenge: mfaChallenge, code: mfaCode.trim() }),
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.message || "MFA confirmation failed");
        setMfaRecoveryCodes(result.recoveryCodes || []);
        setCsrfToken(result.csrf);
        localStorage.setItem("distributorId", result.user.distributorId);
        localStorage.setItem("firmId", result.user.firmId);
        localStorage.setItem("firmName", result.user.firmName);
        localStorage.setItem("userName", result.user.userName);
        localStorage.setItem("role", String(result.user.role || "").toUpperCase());
        localStorage.setItem("userSource", result.user.userSource || "");
        localStorage.setItem("userId", result.user.userId || result.user.userName);
        setMfaChallenge("");
        setMfaCode("");
        onLoginSuccess();
        return;
      }
      const response = await fetch(`${API_URL}/mfa/verify`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-ERP-Browser": "1" },
        credentials: "include",
        body: JSON.stringify({ challenge: mfaChallenge, code: mfaCode.trim() }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message || "MFA verification failed");
      setCsrfToken(result.csrf);
      localStorage.setItem("distributorId", result.user.distributorId);
      localStorage.setItem("firmId", result.user.firmId);
      localStorage.setItem("firmName", result.user.firmName);
      localStorage.setItem("userName", result.user.userName);
      localStorage.setItem("role", String(result.user.role || "").toUpperCase());
      localStorage.setItem("userSource", result.user.userSource || "");
      localStorage.setItem("userId", result.user.userId || result.user.userName);
      setMfaChallenge("");
      setMfaCode("");
      onLoginSuccess();
    } catch (error) {
      alert(error.message || "MFA verification failed");
    } finally {
      setIsLoggingIn(false);
    }
  };

  const switchMode = () => {
    setShowPassword(false);

    if (mode === "login") {
      setMode("register");
      resetRegisterForm();
    } else {
      setMode("login");
      resetLoginForm();
    }
  };

  return (
    <div className={`auth-page ${mode === "register" ? "register-page" : ""}`}>
      {isLoggingIn && <ScreenLoading variant="login-dashboard" title="Signing in..." message="Please wait while we prepare your workspace." />}
      {mode === "register" && <header className="register-brand"><img src={loginLogo} alt="" /><strong>Total Solution ERP</strong></header>}
      {isRegistering && <div className="register-loading-overlay" role="status" aria-live="polite"><div className="register-loading-card"><div className="register-loading-orbit" aria-hidden="true"><Building2 /><span /><i /></div><strong>Creating your account</strong><p>Setting up your distributor workspace...</p></div></div>}
      <div className={`auth-card ${mode === "register" ? "register-card" : ""}`}>
        <div className="auth-left">
          <div className={`auth-form-box ${mode === "register" ? "register-form" : ""}`}>
            <h2>
              {mode === "login" ? (
                <>
                  Welcome Back!
                </>
              ) : (
                <>
                  Register Distributor <span className="register-badge">New Account</span>
                </>
              )}
            </h2>

            <p className="auth-subtitle">
              {mode === "login"
                ? "Sign in to your ERP account"
                : "Create your distributor ERP account"}
            </p>

            <form onSubmit={(event) => mfaChallenge ? (event.preventDefault(), submitMfa()) : handleSubmit(event)}>
              {mfaChallenge && (
                <div className="form-group">
                  {mfaSetupRequired && mfaQr && (
                    <div style={{ textAlign: "center", marginBottom: "12px" }}>
                      <img src={mfaQr} alt="Authenticator setup QR code" style={{ width: "180px", height: "180px" }} />
                    </div>
                  )}
                  {mfaSetupRequired
                    ? <label>Scan the QR code, then enter the 6-digit authenticator code</label>
                    : <label>Enter your authenticator code or recovery code</label>}
                  <div className="input-box">
                    <LockKeyhole className="input-icon" />
                    <input
                      type="text"
                      name="mfaCode"
                      value={mfaCode}
                      onChange={(event) => setMfaCode(event.target.value)}
                      placeholder="000000"
                      autoComplete="one-time-code"
                      required
                    />
                  </div>
                  {mfaRecoveryCodes.length > 0 && (
                    <div style={{ marginTop: "12px" }}>
                      <strong>Save these recovery codes</strong>
                      <div style={{ fontFamily: "monospace", wordBreak: "break-all" }}>
                        {mfaRecoveryCodes.join("  ")}
                      </div>
                    </div>
                  )}
                </div>
              )}
              {mode === "register" && (
                <>
                  <h3 className="register-section register-section-firm">Firm Details</h3>
                  <h3 className="register-section register-section-business">Business Registration</h3>
                  <h3 className="register-section register-section-account">Account Details</h3>
                  <div style={threeColumnRowStyle}>
                    <div className="form-group">
                      <label>Firm Code</label>
                      <div className="input-box">
                        <span className="input-icon">🏢</span>
                        <input
                          type="text"
                          name="firmCode"
                          value={formData.firmCode}
                          onChange={handleChange}
                          placeholder="Enter firm code"
                          required
                        />
                      </div>
                    </div>

                    <div className="form-group">
                      <label>Firm Name</label>
                      <div className="input-box">
                        <span className="input-icon">🏬</span>
                        <input
                          type="text"
                          name="firmName"
                          value={formData.firmName}
                          onChange={handleChange}
                          placeholder="Enter firm name"
                          required
                        />
                      </div>
                    </div>

                    <div className="form-group">
                      <label>Address 1</label>
                      <div className="input-box">
                        <input
                          type="text"
                          name="address1"
                          value={formData.address1}
                          onChange={handleChange}
                          placeholder="Enter address 1"
                        />
                      </div>
                    </div>
                  </div>

                  <div style={threeColumnRowStyle}>
                    <div className="form-group">
                      <label>Address 2</label>
                      <div className="input-box">
                        <input
                          type="text"
                          name="address2"
                          value={formData.address2}
                          onChange={handleChange}
                          placeholder="Enter address 2"
                        />
                      </div>
                    </div>

                    <div className="form-group">
                      <label>City</label>
                      <div className="input-box">
                        <input
                          type="text"
                          name="city"
                          value={formData.city}
                          onChange={handleChange}
                          placeholder="Enter city"
                        />
                      </div>
                    </div>

                    <div className="form-group">
                      <label>Pin Code</label>
                      <div className="input-box">
                        <input
                          type="text"
                          name="pinCode"
                          value={formData.pinCode}
                          onChange={handleChange}
                          placeholder="Enter pin code"
                        />
                      </div>
                    </div>
                  </div>

                  <div style={threeColumnRowStyle}>
                    <div className="form-group">
                      <label>State</label>
                      <div className="input-box select-box">
                        <select
                          name="state"
                          value={formData.state}
                          onChange={handleChange}
                        >
                          <option value="">Select State</option>
                          {indianStates.map((state) => (
                            <option key={state} value={state}>
                              {state}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>

                    <div className="form-group">
                      <label>Country</label>
                      <div className="input-box">
                        <input
                          type="text"
                          name="country"
                          list="countryList"
                          value={formData.country}
                          onChange={handleChange}
                          placeholder="Search country"
                        />
                        <datalist id="countryList">
                          {countries.map((country) => (
                            <option key={country} value={country} />
                          ))}
                        </datalist>
                      </div>
                    </div>

                    <div className="form-group">
                      <label>Phone No.</label>
                      <div className="input-box">
                        <input
                          type="text"
                          name="phoneNo"
                          value={formData.phoneNo}
                          onChange={handleChange}
                          placeholder="Enter phone number"
                        />
                      </div>
                    </div>
                  </div>

                  <div style={threeColumnRowStyle}>
                    <div className="form-group">
                      <label>Mobile No.</label>
                      <div className="input-box">
                        <input
                          type="text"
                          name="mobileNo"
                          value={formData.mobileNo}
                          onChange={handleChange}
                          placeholder="Enter mobile number"
                        />
                      </div>
                    </div>

                    <div className="form-group">
                      <label>Tin No.</label>
                      <div className="input-box">
                        <input
                          type="text"
                          name="tinNo"
                          value={formData.tinNo}
                          onChange={handleChange}
                          placeholder="Enter tin number"
                        />
                      </div>
                    </div>

                    <div className="form-group">
                      <label>Reg No.</label>
                      <div className="input-box">
                        <input
                          type="text"
                          name="regNo"
                          value={formData.regNo}
                          onChange={handleChange}
                          placeholder="Enter registration number"
                        />
                      </div>
                    </div>
                  </div>

                  <div style={threeColumnRowStyle}>
                    <div className="form-group">
                      <label>GST No.</label>
                      <div className="input-box">
                        <input
                          type="text"
                          name="gstNo"
                          value={formData.gstNo}
                          onChange={handleChange}
                          placeholder="Enter GST number"
                        />
                      </div>
                    </div>

                    <div className="form-group">
                      <label>Drug Lic No.</label>
                      <div className="input-box">
                        <input
                          type="text"
                          name="drugLicNo"
                          value={formData.drugLicNo}
                          onChange={handleChange}
                          placeholder="Enter drug licence number"
                        />
                      </div>
                    </div>

                    <div className="form-group">
                      <label>Food Licence No.</label>
                      <div className="input-box">
                        <input
                          type="text"
                          name="foodLicenceNo"
                          value={formData.foodLicenceNo}
                          onChange={handleChange}
                          placeholder="Enter food licence number"
                        />
                      </div>
                    </div>
                  </div>

                  <div style={threeColumnRowStyle}>
                    <div className="form-group">
                      <label>Distributor Id</label>
                      <div className="input-box">
                        <input
                          type="text"
                          name="distributorId"
                          value={formData.distributorId}
                          onChange={handleChange}
                          placeholder="Auto generated if blank"
                        />
                      </div>
                    </div>

                    <div className="form-group">
                      <label>Api Key</label>
                      <div className="input-box">
                        <input
                          type="text"
                          name="apiKey"
                          value={formData.apiKey}
                          onChange={handleChange}
                          placeholder="Enter api key"
                        />
                      </div>
                    </div>

                    <div className="form-group">
                      <label>Email</label>
                      <div className="input-box">
                        <input
                          type="email"
                          name="email"
                          value={formData.email}
                          onChange={handleChange}
                          placeholder="Enter email"
                        />
                      </div>
                    </div>
                  </div>
                </>
              )}

              <div className="form-group">
                <label>User Name</label>
                <div className="input-box">
                  <span className="input-icon" aria-hidden="true">
                    <UserRound />
                  </span>
                  <input
                    type="text"
                    name="userName"
                    value={formData.userName}
                    onChange={handleChange}
                    placeholder="Enter user name"
                    required
                  />
                </div>
              </div>

              <div className="form-group">
                <label>Password</label>
                <div className="input-box">
                  <span className="input-icon" aria-hidden="true">
                    <LockKeyhole />
                  </span>
                  <input
                    type={showPassword ? "text" : "password"}
                    name="password"
                    value={formData.password}
                    onChange={handleChange}
                    onBlur={(event) => {
                      if (mode === "login" && !event.relatedTarget?.closest?.(".auth-btn")) {
                        loadUserFirms(false);
                      }
                    }}
                    placeholder="Enter password"
                    required
                  />

                  <button
                    type="button"
                    className="eye-btn"
                    onClick={() => setShowPassword(!showPassword)}
                    aria-label={showPassword ? "Hide password" : "Show password"}
                  >
                    {showPassword ? <EyeOff /> : <Eye />}
                  </button>
                </div>
              </div>

              {mode === "login" && (
                <>
                  <div className="form-group">
                    <label>Firm Name</label>
                    <div className="input-box select-box">
                      <span className="input-icon" aria-hidden="true">
                        <Building2 />
                      </span>
                      <select
                        name="firmId"
                        value={formData.firmId}
                        onChange={handleChange}
                        required={mode === "login" && firmsLoaded && registeredFirms.length > 1}
                        disabled={
                          loadingFirms ||
                          !formData.userName.trim() ||
                          !formData.password
                        }
                      >
                        <option value="">
                          {loadingFirms
                            ? "Loading firms..."
                            : registeredFirms.length > 0
                            ? "Select Firm"
                            : "Enter username and password"}
                        </option>

                        {registeredFirms.map((firm) => (
                          <option
                            key={firm.firmId || firm._id}
                            value={firm.firmId}
                          >
                            {firm.firmName}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div className="form-group">
                    <label>Working Date</label>
                    <div className="input-box">
                      <span className="input-icon" aria-hidden="true">
                        <CalendarDays />
                      </span>
                      <input
                        type="date"
                        name="workingDate"
                        value={formData.workingDate}
                        onChange={handleChange}
                      />
                    </div>
                  </div>

                  <div className="auth-options">
                    <label className="remember">
                      <input type="checkbox" defaultChecked />
                      <span>Remember me</span>
                    </label>

                    <button type="button" className="forgot-btn">
                      Forgot Password?
                    </button>
                  </div>
                </>
              )}

              <button
                type="submit"
                className={`auth-btn ${isLoggingIn ? "is-launching" : ""}`}
                aria-busy={isLoggingIn || isRegistering}
                disabled={isLoggingIn || isRegistering}
              >
                <span>
                  {mode === "login"
                    ? isLoggingIn
                      ? "Signing in..."
                      : loadingFirms
                      ? "Loading Firms..."
                      : (
                        <>
                          <LockKeyhole className="button-lock" />
                          Login
                        </>
                      )
                    : isRegistering ? "Registering..." : "Register"}
                </span>
                <ArrowRight aria-hidden="true" />
              </button>
            </form>

            <div className="divider">
              <span></span>
              <p>or</p>
              <span></span>
            </div>

            <p className="switch-text">
              {mode === "login"
                ? "Don’t have a distributor account?"
                : "Already have an account?"}{" "}
              <button type="button" onClick={switchMode} disabled={isLoggingIn || isRegistering}>
                {mode === "login" ? "Register Now" : "← Back to Login"}
              </button>
            </p>
          </div>
        </div>

        {mode === "login" && (
          <div className="auth-right">
            <img className="office-scene" src={loginOfficeHero} alt="" />
            <div className="showcase-content">
              <img className="login-logo" src={loginLogo} alt="Total Solution" />
              <p className="managed-by">Developed and Managed by Total Solution</p>
              <div className="showcase-rule" />
              <div className="solution-list" aria-label="Total Solution services">
                <div><Monitor /><span>Desktop<br />ERP</span></div>
                <div><Cloud /><span>Cloud<br />Access</span></div>
                <div><Smartphone /><span>Mobile<br />Solutions</span></div>
                <div><Settings /><span>Business<br />Utilities</span></div>
              </div>
              <p className="showcase-tagline">One solution for a smarter business</p>
            </div>
          </div>
        )}
      </div>

      {mode === "login" && (
        <footer className="auth-footer">
          <div className="footer-contact">
            <span><Phone /> 98509 06140</span>
            <i />
            <span>9657084117</span>
            <span><Mail /> totalsolution2023@gmail.com</span>
            <span><Globe2 /> https://www.totalsolutionerp.com/</span>
          </div>
          <div className="footer-copyright">
            <i />
            <span>© 2026 Total Solution. All rights reserved.</span>
          </div>
        </footer>
      )}
    </div>
  );
};

export default Login;
