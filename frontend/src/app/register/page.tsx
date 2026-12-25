"use client";

import { FormEvent, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Sprout, Truck } from "lucide-react";
import { apiFetch } from "@/lib/api";
import { useLanguage } from "@/components/LanguageProvider";

type AccountType = "driver" | "shipper";

const fieldClassName =
  "w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 outline-none transition placeholder:text-slate-400 focus:border-emerald-600 focus:ring-2 focus:ring-emerald-100";

export default function RegisterPage() {
  const { t } = useLanguage();
  const router = useRouter();
  const [accountType, setAccountType] = useState<AccountType>("driver");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    const formData = new FormData(event.currentTarget);
    const password = String(formData.get("password") || "");
    const passwordConfirmation = String(formData.get("passwordConfirmation") || "");
    if (password !== passwordConfirmation) {
      setError(t("Passwords do not match.", "पासवर्डहरू मेल खाँदैनन्।"));
      return;
    }

    setLoading(true);
    try {
      await apiFetch("/api/auth/register", {
        method: "POST",
        body: JSON.stringify({
          role: accountType,
          name: formData.get("name"),
          phone: formData.get("phone"),
          email: formData.get("email"),
          password,
          password_confirmation: passwordConfirmation,
          vehicle_id: formData.get("vehicleId") || null,
          load_limit: formData.get("loadLimit")
            ? Number(formData.get("loadLimit"))
            : null,
          license_number: formData.get("license") || null,
          pan_number: formData.get("pan"),
        }),
      });
      localStorage.removeItem("farkada_token");
      localStorage.removeItem("farkada_user");
      router.push("/sign-in");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Registration failed.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <main data-theme="combined" className="min-h-screen bg-slate-50 px-4 py-10 text-slate-900 sm:py-14">
      <div className="mx-auto max-w-2xl">
        <Link href="/" className="inline-flex items-center gap-2 text-sm font-bold text-slate-800">
          <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-600 text-white">
            <Truck size={19} aria-hidden="true" />
          </span>
          Farkada AI
        </Link>

        <section className="mt-8 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm sm:p-8">
          <div className="mb-7">
            <p className="text-sm font-semibold text-emerald-700">{t("Join the Farkada network", "फर्कदा नेटवर्कमा जोडिनुहोस्")}</p>
            <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-950">{t("Create your account", "आफ्नो खाता खोल्नुहोस्")}</h1>
            <p className="mt-2 text-sm text-slate-600">{t("Choose how you want to use Farkada AI.", "तपाईं फर्कदा एआई कसरी प्रयोग गर्न चाहनुहुन्छ छान्नुहोस्।")}</p>
          </div>

          <div className="mb-7 grid grid-cols-2 gap-3" role="group" aria-label={t("Choose account type", "खाताको प्रकार छान्नुहोस्")}>
            <button
              type="button"
              aria-pressed={accountType === "driver"}
              onClick={() => {
                setAccountType("driver");
                setError("");
              }}
              className={`theme-driver-role role-card flex items-center gap-3 rounded-xl border p-4 text-left transition ${
                accountType === "driver"
                  ? "role-card-selected"
                  : ""
              }`}
            >
              <span className="role-icon rounded-lg p-2">
                <Truck size={20} aria-hidden="true" />
              </span>
              <span>
                <span className="role-title block text-sm font-semibold">{t("Driver", "चालक")}</span>
                <span className="block text-xs text-slate-500">{t("Offer transport", "यातायात सेवा दिनुहोस्")}</span>
              </span>
            </button>
            <button
              type="button"
              aria-pressed={accountType === "shipper"}
              onClick={() => {
                setAccountType("shipper");
                setError("");
              }}
              className={`theme-shipper-role role-card flex items-center gap-3 rounded-xl border p-4 text-left transition ${
                accountType === "shipper"
                  ? "role-card-selected"
                  : ""
              }`}
            >
              <span className="role-icon rounded-lg p-2">
                <Sprout size={20} aria-hidden="true" />
              </span>
              <span>
                <span className="role-title block text-sm font-semibold">{t("Shipper", "सामान पठाउने")}</span>
                <span className="block text-xs text-slate-500">{t("Ship your goods", "आफ्नो सामान पठाउनुहोस्")}</span>
              </span>
            </button>
          </div>

          {error && (
            <div role="alert" className="mb-5 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">
              {error}
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label htmlFor="name" className="mb-1.5 block text-sm font-medium text-slate-700">{t("Name", "नाम")}</label>
              <input id="name" name="name" type="text" autoComplete="name" placeholder={t("Your full name", "तपाईंको पूरा नाम")} className={fieldClassName} required />
            </div>
            <div>
              <label htmlFor="phone" className="mb-1.5 block text-sm font-medium text-slate-700">{t("Phone number", "फोन नम्बर")}</label>
              <input id="phone" name="phone" type="tel" autoComplete="tel" placeholder="98XXXXXXXX" className={fieldClassName} required />
            </div>
            <div>
              <label htmlFor="email" className="mb-1.5 block text-sm font-medium text-slate-700">{t("Email", "इमेल")}</label>
              <input id="email" name="email" type="email" autoComplete="email" placeholder="you@example.com" className={fieldClassName} required />
            </div>
            <div>
              <label htmlFor="password" className="mb-1.5 block text-sm font-medium text-slate-700">{t("Password", "पासवर्ड")}</label>
              <input id="password" name="password" type="password" autoComplete="new-password" minLength={8} className={fieldClassName} required />
            </div>
            <div>
              <label htmlFor="passwordConfirmation" className="mb-1.5 block text-sm font-medium text-slate-700">{t("Confirm password", "पासवर्ड पुष्टि गर्नुहोस्")}</label>
              <input id="passwordConfirmation" name="passwordConfirmation" type="password" autoComplete="new-password" minLength={8} className={fieldClassName} required />
            </div>

            {accountType === "driver" && (
              <>
                <div>
                  <label htmlFor="vehicleId" className="mb-1.5 block text-sm font-medium text-slate-700">{t("Vehicle ID (number plate)", "सवारी साधनको नम्बर प्लेट")}</label>
                  <input id="vehicleId" name="vehicleId" type="text" placeholder="e.g. BA 2 KHA 1234" className={fieldClassName} required />
                </div>
                <div>
                  <label htmlFor="loadLimit" className="mb-1.5 block text-sm font-medium text-slate-700">{t("Vehicle load limit (kg)", "सवारी साधनको भार क्षमता (केजी)")}</label>
                  <input id="loadLimit" name="loadLimit" type="number" min="1" step="1" placeholder="e.g. 5000" className={fieldClassName} required />
                </div>
                <div>
                  <label htmlFor="license" className="mb-1.5 block text-sm font-medium text-slate-700">{t("License number", "चालक अनुमतिपत्र नम्बर")}</label>
                  <input id="license" name="license" type="text" placeholder={t("Your driving license number", "तपाईंको चालक अनुमतिपत्र नम्बर")} className={fieldClassName} required />
                </div>
              </>
            )}

            <div>
              <label htmlFor="pan" className="mb-1.5 block text-sm font-medium text-slate-700">{t("PAN number", "प्यान नम्बर")}</label>
              <input id="pan" name="pan" type="text" placeholder={t("Your PAN number", "तपाईंको प्यान नम्बर")} className={fieldClassName} required />
            </div>

            <button
              type="submit"
              disabled={loading}
              className="w-full rounded-lg bg-emerald-700 px-4 py-3 text-sm font-semibold text-white transition hover:bg-emerald-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700"
            >
              {loading
                ? t("Creating account...", "खाता बनाउँदैछ...")
                : accountType === "driver"
                  ? t("Create driver account", "चालक खाता खोल्नुहोस्")
                  : t("Create shipper account", "सामान पठाउने खाता खोल्नुहोस्")}
            </button>
          </form>

          <p className="mt-6 text-center text-sm text-slate-600">
            {t("Already have an account?", "पहिले नै खाता छ?")}{" "}
            <Link href="/sign-in" className="font-semibold text-emerald-700 hover:text-emerald-800">
              {t("Sign in", "साइन इन")}
            </Link>
          </p>
        </section>
        <p className="mt-5 text-center text-xs text-slate-500">
          {t("Your registration details are saved with your account.", "तपाईंको दर्ता विवरण खातामा सुरक्षित गरिन्छ।")}
        </p>
      </div>
    </main>
  );
}
