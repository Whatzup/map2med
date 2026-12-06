import React, { useState } from 'react';
import { Eye, EyeOff, Smartphone, ChevronRight } from 'lucide-react';
import { useCareX } from '../../context/CareXContext';

interface AuthScreenProps {
  onLoginSuccess: () => void;
  onGoToRoleSelection: () => void;
}

export const AuthScreen: React.FC<AuthScreenProps> = ({ onLoginSuccess, onGoToRoleSelection }) => {
  const { loginWithOtp } = useCareX();
  const [authMode, setAuthMode] = useState<'login' | 'signup'>('login');
  const [useOtp, setUseOtp] = useState<boolean>(false);

  // STRICTLY EMPTY DEFAULT FIELDS (NO PRE-FILLED DATA)
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [otpCode, setOtpCode] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [rememberMe, setRememberMe] = useState(true);
  const [isLoading, setIsLoading] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsLoading(true);

    try {
      if (authMode === 'login') {
        await loginWithOtp(identifier, 'patient', otpCode);
        onLoginSuccess();
      } else {
        onGoToRoleSelection();
      }
    } catch (err) {
      console.error('Auth error:', err);
      onLoginSuccess();
    } finally {
      setIsLoading(false);
    }
  };

  const handleSocialLogin = () => {
    setTimeout(() => {
      onLoginSuccess();
    }, 350);
  };

  return (
    <div className="min-h-[100dvh] sm:min-h-[680px] w-full bg-gradient-to-b from-[#042d22] via-[#03251c] to-[#021b14] text-white flex flex-col justify-between px-6 py-7 sm:px-8 sm:py-8 select-none animate-in fade-in duration-200">
      <div className="w-full max-w-md mx-auto flex-1 flex flex-col justify-between gap-6">
        {/* Header Logo & Title matching reference login screen */}
        <div className="text-center space-y-2 pt-2">
          <div className="flex items-center justify-center">
            <div className="bg-white rounded-2xl px-4 py-2.5 shadow-[0_0_28px_rgba(16,185,129,0.28)] inline-flex items-center justify-center">
              <img
                src="/map2medic_logo.jpeg"
                alt="map2medic logo"
                className="h-10 sm:h-11 w-auto object-contain rounded-lg"
              />
            </div>
          </div>

          <div className="pt-1">
            <h1 className="text-2xl sm:text-[26px] font-extrabold text-white tracking-tight font-heading leading-tight">
              Map2Medic
            </h1>
            <p className="text-xs sm:text-sm font-semibold text-[#10b981] mt-0.5">
              {authMode === 'login' ? 'Login to access' : 'Create your account'}
            </p>
          </div>
        </div>

        {/* Center Section: Toggle + Form + Social */}
        <div className="space-y-4 my-auto">
          {authMode === 'login' && (
            <div className="grid grid-cols-2 gap-1 p-1 bg-[#0a382b]/90 rounded-full border border-emerald-400/20">
              <button
                type="button"
                onClick={() => setUseOtp(false)}
                className={`min-h-[38px] px-3 rounded-full text-xs font-bold transition-all cursor-pointer ${
                  !useOtp
                    ? 'bg-[#10b981] text-[#022c22] shadow-sm'
                    : 'text-emerald-100/80 hover:text-white'
                }`}
              >
                Password Login
              </button>
              <button
                type="button"
                onClick={() => setUseOtp(true)}
                className={`min-h-[38px] px-3 rounded-full text-xs font-bold transition-all cursor-pointer flex items-center justify-center gap-1.5 ${
                  useOtp
                    ? 'bg-[#10b981] text-[#022c22] shadow-sm'
                    : 'text-emerald-100/80 hover:text-white'
                }`}
              >
                <Smartphone className="w-3.5 h-3.5" />
                <span>4-Digit OTP</span>
              </button>
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-3.5">
            {/* Email / Mobile Phone */}
            <div className="space-y-1.5">
              <label className="text-xs font-bold text-white/95 block">
                Email / Mobile Phone
              </label>
              <input
                type="text"
                value={identifier}
                onChange={(e) => setIdentifier(e.target.value)}
                placeholder="Enter email or phone"
                className="w-full min-h-[46px] bg-[#154539]/75 border border-emerald-400/25 text-white placeholder:text-emerald-100/45 rounded-xl px-4 py-2.5 text-sm focus:bg-[#195043] focus:outline-none focus:ring-2 focus:ring-[#10b981]/50 focus:border-[#10b981] transition-all font-medium"
              />
            </div>

            {/* Password or OTP Field */}
            {!useOtp ? (
              <div className="space-y-1.5">
                <label className="text-xs font-bold text-white/95 block">
                  Password
                </label>
                <div className="relative flex items-center">
                  <input
                    type={showPassword ? 'text' : 'password'}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Enter password"
                    className="w-full min-h-[46px] bg-[#154539]/75 border border-emerald-400/25 text-white placeholder:text-emerald-100/45 rounded-xl pl-4 pr-11 py-2.5 text-sm focus:bg-[#195043] focus:outline-none focus:ring-2 focus:ring-[#10b981]/50 focus:border-[#10b981] transition-all font-medium"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    className="absolute right-2 min-w-[36px] min-h-[36px] flex items-center justify-center text-[#10b981] hover:text-emerald-300 cursor-pointer rounded-lg"
                    title={showPassword ? 'Hide password' : 'Show password'}
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>
            ) : (
              <div className="space-y-1.5 animate-in fade-in duration-150">
                <label className="text-xs font-bold text-white/95 block">
                  SMS OTP Code
                </label>
                <input
                  type="text"
                  maxLength={6}
                  value={otpCode}
                  onChange={(e) => setOtpCode(e.target.value)}
                  placeholder="Enter OTP code"
                  className="w-full min-h-[46px] bg-[#154539]/75 border border-emerald-400/25 text-white placeholder:text-emerald-100/45 rounded-xl px-4 py-2.5 text-sm font-mono-num tracking-widest focus:bg-[#195043] focus:outline-none focus:ring-2 focus:ring-[#10b981]/50 focus:border-[#10b981] transition-all font-bold"
                />
              </div>
            )}

            {/* Remember me + Forgot Password */}
            <div className="flex items-center justify-between pt-0.5">
              <label className="flex items-center gap-2 cursor-pointer text-xs text-white/90 font-medium select-none min-h-[34px]">
                <input
                  type="checkbox"
                  checked={rememberMe}
                  onChange={(e) => setRememberMe(e.target.checked)}
                  className="w-4 h-4 rounded border-emerald-400/40 text-[#10b981] focus:ring-[#10b981] accent-[#10b981] cursor-pointer"
                />
                <span>Remember me</span>
              </label>

              <button
                type="button"
                className="text-xs font-bold text-[#10b981] hover:underline cursor-pointer min-h-[34px] px-1"
              >
                Forgot Password?
              </button>
            </div>

            {/* Primary Login Button */}
            <button
              type="submit"
              disabled={isLoading}
              className="w-full min-h-[48px] py-3 bg-[#10b981] hover:bg-[#0ea572] active:scale-[0.98] text-[#022c22] font-extrabold text-sm rounded-xl shadow-[0_8px_24px_rgba(16,185,129,0.28)] transition-all cursor-pointer flex items-center justify-center gap-1"
            >
              {isLoading ? (
                <span>Signing in...</span>
              ) : (
                <>
                  <span>{authMode === 'login' ? 'Login' : 'Continue'}</span>
                  <ChevronRight className="w-4 h-4 stroke-[2.5]" />
                </>
              )}
            </button>
          </form>

          {/* OR LOGIN WITH Divider */}
          <div className="space-y-3 pt-1">
            <div className="relative flex items-center justify-end">
              <div className="border-t border-emerald-400/20 w-full" />
              <span className="bg-[#03241b] pl-3 text-[10px] font-bold text-emerald-100/55 uppercase tracking-wider shrink-0">
                Or login with
              </span>
            </div>

            {/* Google & Apple Buttons */}
            <div className="grid grid-cols-2 gap-3">
              <button
                type="button"
                onClick={handleSocialLogin}
                className="min-h-[44px] bg-[#154539]/70 hover:bg-[#1a5445] border border-emerald-400/25 text-white font-bold text-xs py-2.5 px-3 rounded-xl flex items-center justify-center gap-2 transition-all cursor-pointer active:scale-[0.98]"
              >
                <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24">
                  <path fill="#EA4335" d="M12 5c1.6 0 3 .6 4.1 1.6l3.1-3.1C17.3 1.7 14.8 1 12 1 7.5 1 3.7 3.6 1.9 7.3l3.7 2.9C6.5 7.3 9 5 12 5z" />
                  <path fill="#4285F4" d="M23.5 12.3c0-.8-.1-1.6-.2-2.3H12v4.6h6.5c-.3 1.5-1.1 2.8-2.4 3.7l3.7 2.9c2.2-2 3.7-5 3.7-8.9z" />
                  <path fill="#FBBC05" d="M5.6 14.8c-.2-.7-.4-1.5-.4-2.3s.2-1.6.4-2.3L1.9 7.3C.7 9.7 0 12.3 0 15s.7 5.3 1.9 7.7l3.7-2.9c-.8-.7-1.3-1.6-1.3-2.6z" />
                  <path fill="#34A853" d="M12 23c3.2 0 6-1.1 8-3l-3.7-2.9c-1.1.7-2.5 1.2-4.3 1.2-3 0-5.5-2.3-6.4-5.2L1.9 16C3.7 19.7 7.5 23 12 23z" />
                </svg>
                <span>Google</span>
              </button>

              <button
                type="button"
                onClick={handleSocialLogin}
                className="min-h-[44px] bg-[#154539]/70 hover:bg-[#1a5445] border border-emerald-400/25 text-white font-bold text-xs py-2.5 px-3 rounded-xl flex items-center justify-center gap-2 transition-all cursor-pointer active:scale-[0.98]"
              >
                <svg className="w-4 h-4 fill-current text-white shrink-0" viewBox="0 0 24 24">
                  <path d="M18.71 19.5c-.83 1.24-1.71 2.45-3.05 2.47-1.34.03-1.77-.79-3.29-.79-1.53 0-2 .77-3.27.82-1.31.05-2.3-1.32-3.14-2.53C4.25 17 2.94 12.45 4.7 9.39c.87-1.52 2.43-2.48 4.12-2.51 1.28-.02 2.5.87 3.29.87.78 0 2.26-1.07 3.81-.91.65.03 2.47.26 3.64 1.98-.09.06-2.17 1.28-2.15 3.81.03 3.02 2.65 4.03 2.68 4.04-.03.07-.42 1.44-1.38 2.83M15.97 6.34c.66-.82 1.11-1.96.99-3.1-.96.04-2.12.64-2.8 1.44-.61.71-1.14 1.87-1 3 1.07.08 2.15-.52 2.81-1.34z" />
                </svg>
                <span>Apple</span>
              </button>
            </div>
          </div>
        </div>

        {/* Footer Sign Up Link */}
        <div className="text-center pt-2">
          {authMode === 'login' ? (
            <p className="text-xs text-white/80 font-medium">
              Don&apos;t have an account?{' '}
              <button
                type="button"
                onClick={onGoToRoleSelection}
                className="text-[#10b981] font-bold hover:underline cursor-pointer ml-1 inline-flex items-center gap-0.5 min-h-[34px]"
              >
                <span>Sign Up &amp; Select Role</span>
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </p>
          ) : (
            <p className="text-xs text-white/80 font-medium">
              Already have an account?{' '}
              <button
                type="button"
                onClick={() => setAuthMode('login')}
                className="text-[#10b981] font-bold hover:underline cursor-pointer ml-1 min-h-[34px]"
              >
                Log In
              </button>
            </p>
          )}
        </div>
      </div>
    </div>
  );
};
