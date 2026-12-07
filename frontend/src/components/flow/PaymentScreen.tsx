import React, { useState } from 'react';
import {
  ChevronLeft,
  ShieldCheck,
  Lock,
  CreditCard,
  Smartphone,
  Building2,
  Banknote,
  CheckCircle2,
  ArrowRight,
  AlertCircle,
  Loader2,
  Wallet
} from 'lucide-react';
import { HeaderBar } from './HeaderBar';
import { API_ROOT } from '../../api/client';
import { PaymentMethod } from '../../types/carex';
import { FlowCartItem } from '../../types/flowTypes';

interface PaymentScreenProps {
  cartItems: FlowCartItem[];
  totalAmount: number;
  deliveryAddress?: string;
  initialMethod?: PaymentMethod;
  initialGateway?: 'payu' | null;
  onBackToCart: () => void;
  onPaymentSuccess: (method: PaymentMethod, details: any) => Promise<void>;
  onAddressClick?: () => void;
  onCallSupportClick?: () => void;
}

export const PaymentScreen: React.FC<PaymentScreenProps> = ({
  cartItems,
  totalAmount,
  deliveryAddress,
  initialMethod,
  initialGateway = null,
  onBackToCart,
  onPaymentSuccess,
  onAddressClick,
  onCallSupportClick
}) => {
  const [selectedGateway, setSelectedGateway] = useState<'payu' | null>(initialGateway);
  const [selectedMethod, setSelectedMethod] = useState<PaymentMethod>(initialMethod || 'upi');
  const [selectedUpiApp, setSelectedUpiApp] = useState<'gpay' | 'phonepe' | 'paytm' | 'custom'>('gpay');
  const [upiId, setUpiId] = useState('');

  const [cardNumber, setCardNumber] = useState('');
  const [cardExpiry, setCardExpiry] = useState('');
  const [cardCvv, setCardCvv] = useState('');
  const [cardHolder, setCardHolder] = useState('');

  const [selectedBank, setSelectedBank] = useState('HDFC Bank');

  const [isProcessing, setIsProcessing] = useState(false);
  const [isPaymentConfirmed, setIsPaymentConfirmed] = useState(false);
  const [confirmedDetails, setConfirmedDetails] = useState<any>(null);
  const [errorMsg, setErrorMsg] = useState('');

  const subTotal = cartItems.reduce((acc, i) => acc + i.service.price * i.quantity, 0);
  const convenienceFee = cartItems.length > 0 ? 30 : 0;

  const handleCardNumberChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const raw = e.target.value.replace(/\D/g, '').slice(0, 16);
    const formatted = raw.replace(/(\d{4})/g, '$1 ').trim();
    setCardNumber(formatted);
  };

  const handleExpiryChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const raw = e.target.value.replace(/\D/g, '').slice(0, 4);
    if (raw.length >= 2) {
      setCardExpiry(`${raw.slice(0, 2)}/${raw.slice(2)}`);
    } else {
      setCardExpiry(raw);
    }
  };

  const handlePayNow = async () => {
    setErrorMsg('');

    if (selectedMethod === 'upi' && selectedUpiApp === 'custom') {
      if (!upiId || !upiId.includes('@')) {
        setErrorMsg('Please enter a valid UPI ID (e.g., yourname@okhdfcbank)');
        return;
      }
    }

    if (selectedMethod === 'card') {
      if (cardNumber.replace(/\s/g, '').length < 15) {
        setErrorMsg('Please enter a valid 16-digit card number');
        return;
      }
      if (cardExpiry.length < 5) {
        setErrorMsg('Please enter a valid MM/YY expiry');
        return;
      }
      if (cardCvv.length < 3) {
        setErrorMsg('Please enter a valid 3-digit CVV');
        return;
      }
    }

    setIsProcessing(true);

    try {
      const amountPaise = Math.round((totalAmount || subTotal + convenienceFee || 500) * 100);
      const orderRes = await fetch(`${API_ROOT}/payments/create-order`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          amount: amountPaise,
          currency: 'INR',
          method: selectedMethod,
          receipt: `rcpt_${Date.now()}`,
        }),
      });

      const orderData = await orderRes.json().catch(() => null);
      if (!orderRes.ok || !orderData?.success) {
        throw new Error(
          orderData?.error ||
          orderData?.detail ||
          `Could not initialize gateway payment order (HTTP ${orderRes.status}).`
        );
      }

      const gatewayOrderId = orderData.orderId;
      const paymentId = orderData.sandboxPaymentId || `pay_sbx_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`;
      const signature = orderData.sandboxSignature || `sig_${Math.random().toString(36).substring(2)}_${Date.now()}`;

      const verifyRes = await fetch(`${API_ROOT}/payments/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          orderId: gatewayOrderId,
          paymentId,
          signature,
          amount: amountPaise,
        }),
      });

      const verifyData = await verifyRes.json().catch(() => null);
      if (!verifyRes.ok || !verifyData?.success) {
        throw new Error(
          verifyData?.error ||
          verifyData?.detail ||
          `Payment cryptographic signature verification failed (HTTP ${verifyRes.status}).`
        );
      }

      const paymentDetails = {
        method: selectedMethod,
        gateway: selectedGateway === 'payu' ? 'PayU' : (orderData.gateway || 'Razorpay Sandbox'),
        upiApp: selectedMethod === 'upi' ? selectedUpiApp : undefined,
        upiId: selectedMethod === 'upi' && selectedUpiApp === 'custom' ? upiId : undefined,
        cardLast4: selectedMethod === 'card' ? cardNumber.slice(-4) : undefined,
        bank: selectedMethod === 'net_banking' ? selectedBank : undefined,
        transactionId: paymentId,
        orderId: gatewayOrderId,
        signature: verifyData.signature || signature,
        paidAt: new Date().toISOString(),
      };

      setIsPaymentConfirmed(true);
      setConfirmedDetails(paymentDetails);

      await onPaymentSuccess(selectedMethod, paymentDetails);
    } catch (err: any) {
      setIsPaymentConfirmed(false);
      setIsProcessing(false);
      setErrorMsg(err.message || 'Payment transaction failed. Please try again.');
    }
  };

  if (isPaymentConfirmed) {
    return (
      <div className="flex-1 flex flex-col bg-[#f6f8f7] text-slate-900 text-left min-h-screen">
        <HeaderBar
          currentAddress={deliveryAddress}
          onAddressClick={undefined}
          onCallSupportClick={onCallSupportClick}
        />

        {/* Title Bar */}
        <div className="px-3 sm:px-5 py-2.5 bg-white border-b border-slate-200/80 flex items-center justify-between">
          <div className="flex items-center gap-2 text-slate-900 font-bold text-xs min-h-[40px]">
            <CheckCircle2 className="w-4 h-4 text-emerald-600 stroke-[2.5]" />
            <span>{selectedMethod === 'cash' ? 'Booking Confirmed' : 'Payment Confirmed'}</span>
          </div>

          <span className="text-[11px] font-bold text-emerald-800 bg-emerald-50 px-2.5 py-1 rounded-lg border border-emerald-200 flex items-center gap-1.5">
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-ping inline-block" />
            Connecting Specialist
          </span>
        </div>

        {/* Confirmation & Dispatch Status Content */}
        <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-8 max-w-lg mx-auto w-full flex flex-col items-center justify-center text-center">
          {/* Animated Success Badge */}
          <div className="relative mb-5">
            <div className="w-20 h-20 rounded-full bg-emerald-100 flex items-center justify-center border-4 border-emerald-500 shadow-lg shadow-emerald-500/20">
              <CheckCircle2 className="w-10 h-10 text-emerald-600 stroke-[2.5]" />
            </div>
            <div className="absolute -inset-1 rounded-full border-2 border-emerald-400/40 animate-ping pointer-events-none" />
          </div>

          <h2 className="text-xl sm:text-2xl font-black text-slate-900 tracking-tight">
            {selectedMethod === 'cash' ? 'Visit Request Confirmed!' : 'Payment Successful!'}
          </h2>

          <div className="mt-2 inline-flex items-center gap-2 px-3 py-1 bg-emerald-50 border border-emerald-200 rounded-full text-emerald-800 font-bold text-sm">
            <span>₹{totalAmount.toLocaleString('en-IN')}</span>
            <span className="text-emerald-400">•</span>
            <span className="text-xs uppercase tracking-wider font-semibold">
              {selectedMethod === 'cash' ? 'Pay on Visit' : (confirmedDetails?.gateway || 'Online Verified')}
            </span>
          </div>

          {confirmedDetails?.transactionId && (
            <p className="text-[11px] font-mono text-slate-400 mt-2">
              Ref ID: {confirmedDetails.transactionId}
            </p>
          )}

          {/* Dispatch Status Card */}
          <div className="mt-6 w-full bg-white rounded-2xl p-4 sm:p-5 border border-slate-200/80 shadow-sm text-left space-y-3.5">
            <div className="flex items-center gap-3 border-b border-slate-100 pb-3">
              <div className="w-9 h-9 rounded-xl bg-teal-50 flex items-center justify-center text-teal-700 shrink-0">
                <Loader2 className="w-5 h-5 animate-spin text-teal-700" />
              </div>
              <div>
                <h4 className="text-xs font-bold text-slate-900 leading-tight">Dispatching Care Specialist</h4>
                <p className="text-[11px] text-slate-500 mt-0.5">Searching and notifying nearest verified clinicians</p>
              </div>
            </div>

            {/* Checkpoints */}
            <div className="space-y-2.5 text-xs">
              <div className="flex items-center gap-2.5 text-emerald-700 font-medium">
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                <span>{selectedMethod === 'cash' ? 'Visit booking verified' : 'Payment cryptographic signature verified'}</span>
              </div>
              <div className="flex items-center gap-2.5 text-emerald-700 font-medium">
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                <span>Prescription &amp; service cart registered</span>
              </div>
              <div className="flex items-center gap-2.5 text-teal-800 font-bold">
                <div className="w-4 h-4 rounded-full border-2 border-teal-600 border-t-transparent animate-spin shrink-0" />
                <span>Sending live request to specialists...</span>
              </div>
            </div>

            {/* Progress bar */}
            <div className="w-full bg-slate-100 rounded-full h-1.5 overflow-hidden">
              <div className="h-full bg-gradient-to-r from-teal-600 to-emerald-500 rounded-full w-4/5 animate-pulse" />
            </div>
          </div>

          <p className="text-[11px] text-slate-400 mt-4 max-w-sm">
            Please stay on this screen while we connect you to an available care specialist...
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="flex-1 flex flex-col bg-[#f6f8f7] text-slate-900 text-left min-h-screen">
      <HeaderBar
        currentAddress={deliveryAddress}
        onAddressClick={onAddressClick}
        onCallSupportClick={onCallSupportClick}
      />

      {/* Title Bar */}
      <div className="px-3 sm:px-5 py-2.5 bg-white border-b border-slate-200/80 flex items-center justify-between">
        <button
          type="button"
          onClick={onBackToCart}
          className="flex items-center gap-1.5 text-slate-900 font-bold text-xs min-h-[40px] hover:text-teal-800 transition-colors cursor-pointer"
        >
          <ChevronLeft className="w-4 h-4 stroke-[2.5]" />
          <span>Checkout &amp; Payment</span>
        </button>

        <span className="text-[11px] font-bold text-teal-800 bg-teal-50 px-2.5 py-1 rounded-lg border border-teal-200">
          Step 2 of 3
        </span>
      </div>

      {/* Scrollable Payment Options */}
      <div className="flex-1 overflow-y-auto px-3 sm:px-5 py-4 space-y-4 pb-36 max-w-3xl mx-auto w-full">
        {/* Payable Amount Banner */}
        <div className="bg-gradient-to-br from-teal-900 to-emerald-800 text-white rounded-2xl p-4 sm:p-5 shadow-md">
          <div className="flex items-center justify-between mb-1">
            <span className="text-[11px] uppercase tracking-wider font-semibold text-emerald-200">
              Total Payable
            </span>
            <span className="text-xs bg-white/15 px-2.5 py-0.5 rounded-lg font-semibold">
              {cartItems.length} {cartItems.length === 1 ? 'Service' : 'Services'}
            </span>
          </div>

          <div className="flex items-baseline gap-2 mt-1">
            <span className="font-mono-num text-2xl sm:text-3xl font-bold text-white">
              ₹{totalAmount.toLocaleString('en-IN')}
            </span>
            <span className="text-xs text-teal-200">taxes &amp; fees included</span>
          </div>

          <div className="mt-3 pt-2.5 border-t border-white/15 flex items-center justify-between text-xs text-teal-100">
            <span>Subtotal: ₹{subTotal}</span>
            <span>Convenience fee: ₹{convenienceFee}</span>
          </div>
        </div>

        {/* Error Alert */}
        {errorMsg && (
          <div className="bg-rose-50 border border-rose-200 text-rose-800 text-xs p-3.5 rounded-2xl flex items-center gap-2">
            <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

        {/* Payment Methods */}
        <div className="space-y-2.5">
          <h3 className="text-sm font-bold text-slate-900">Select Payment Method</h3>

          {/* Option 0: PayU Gateway */}
          <div className={`bg-white rounded-2xl border transition-all overflow-hidden ${selectedGateway === 'payu' ? 'border-teal-600 ring-1 ring-teal-600/30 shadow-xs' : 'border-slate-200 hover:border-slate-300'}`}>
            <label className="flex items-center justify-between p-3.5 cursor-pointer min-h-[56px]">
              <div className="flex items-center gap-3">
                <input
                  type="radio"
                  name="paymentMethod"
                  checked={selectedGateway === 'payu'}
                  onChange={() => {
                    setSelectedGateway('payu');
                    setSelectedMethod('wallet');
                  }}
                  className="w-4 h-4 accent-teal-700"
                />
                <div className="flex items-center gap-2.5">
                  <div className="w-9 h-9 rounded-xl bg-emerald-50 text-emerald-800 flex items-center justify-center border border-emerald-200">
                    <Wallet className="w-4 h-4 text-emerald-700" />
                  </div>
                  <div>
                    <span className="text-xs font-bold text-slate-900 block">PayU Payment Gateway</span>
                    <span className="text-[11px] text-slate-500">UPI, Cards, Wallets &amp; NetBanking via PayU</span>
                  </div>
                </div>
              </div>
              <span className="text-[10px] font-bold text-emerald-800 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded-md shrink-0">
                Recommended
              </span>
            </label>
          </div>

          {/* Option 1: UPI */}
          <div className={`bg-white rounded-2xl border transition-all overflow-hidden ${selectedGateway === null && selectedMethod === 'upi' ? 'border-teal-600 ring-1 ring-teal-600/30 shadow-xs' : 'border-slate-200 hover:border-slate-300'}`}>
            <label className="flex items-center justify-between p-3.5 cursor-pointer min-h-[56px]">
              <div className="flex items-center gap-3">
                <input
                  type="radio"
                  name="paymentMethod"
                  checked={selectedGateway === null && selectedMethod === 'upi'}
                  onChange={() => {
                    setSelectedGateway(null);
                    setSelectedMethod('upi');
                  }}
                  className="w-4 h-4 accent-teal-700"
                />
                <div className="flex items-center gap-2.5">
                  <div className="w-9 h-9 rounded-xl bg-teal-50 text-teal-800 flex items-center justify-center border border-teal-100">
                    <Smartphone className="w-4 h-4 text-teal-700" />
                  </div>
                  <div>
                    <span className="text-xs font-bold text-slate-900 block">UPI Instant Pay</span>
                    <span className="text-[11px] text-slate-500">Google Pay, PhonePe, Paytm, or UPI ID</span>
                  </div>
                </div>
              </div>
            </label>

            {selectedGateway === null && selectedMethod === 'upi' && (
              <div className="px-3.5 pb-3.5 pt-2.5 border-t border-slate-100 bg-slate-50/50 space-y-3">
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                  <button
                    type="button"
                    onClick={() => setSelectedUpiApp('gpay')}
                    className={`min-h-[44px] py-2 px-3 rounded-xl border text-xs font-bold flex items-center justify-center gap-1.5 transition-all duration-200 ease-out active:scale-[0.97] cursor-pointer ${
                      selectedUpiApp === 'gpay'
                        ? 'bg-teal-50 border-teal-600 text-teal-900'
                        : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <span>Google Pay</span>
                    {selectedUpiApp === 'gpay' && <CheckCircle2 className="w-3.5 h-3.5 text-teal-700" />}
                  </button>

                  <button
                    type="button"
                    onClick={() => setSelectedUpiApp('phonepe')}
                    className={`min-h-[44px] py-2 px-3 rounded-xl border text-xs font-bold flex items-center justify-center gap-1.5 transition-all duration-200 ease-out active:scale-[0.97] cursor-pointer ${
                      selectedUpiApp === 'phonepe'
                        ? 'bg-teal-50 border-teal-600 text-teal-900'
                        : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <span>PhonePe</span>
                    {selectedUpiApp === 'phonepe' && <CheckCircle2 className="w-3.5 h-3.5 text-teal-700" />}
                  </button>

                  <button
                    type="button"
                    onClick={() => setSelectedUpiApp('paytm')}
                    className={`col-span-2 sm:col-span-1 min-h-[44px] py-2 px-3 rounded-xl border text-xs font-bold flex items-center justify-center gap-1.5 transition-all duration-200 ease-out active:scale-[0.97] cursor-pointer ${
                      selectedUpiApp === 'paytm'
                        ? 'bg-teal-50 border-teal-600 text-teal-900'
                        : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <span>Paytm</span>
                    {selectedUpiApp === 'paytm' && <CheckCircle2 className="w-3.5 h-3.5 text-teal-700" />}
                  </button>
                </div>

                <div>
                  <label className="text-[11px] font-semibold text-slate-600 mb-1 block">
                    Or Enter UPI ID / VPA
                  </label>
                  <input
                    type="text"
                    placeholder="e.g. mobile@upi or username@okhdfcbank"
                    value={upiId}
                    onChange={(e) => {
                      setUpiId(e.target.value);
                      setSelectedUpiApp('custom');
                    }}
                    className="w-full bg-white border border-slate-200 rounded-xl px-3 min-h-[44px] text-xs focus:ring-2 focus:ring-teal-600 focus:outline-hidden"
                  />
                </div>
              </div>
            )}
          </div>

          {/* Option 2: Credit / Debit Card */}
          <div className={`bg-white rounded-2xl border transition-all overflow-hidden ${selectedGateway === null && selectedMethod === 'card' ? 'border-teal-600 ring-1 ring-teal-600/30 shadow-xs' : 'border-slate-200 hover:border-slate-300'}`}>
            <label className="flex items-center justify-between p-3.5 cursor-pointer min-h-[56px]">
              <div className="flex items-center gap-3">
                <input
                  type="radio"
                  name="paymentMethod"
                  checked={selectedGateway === null && selectedMethod === 'card'}
                  onChange={() => {
                    setSelectedGateway(null);
                    setSelectedMethod('card');
                  }}
                  className="w-4 h-4 accent-teal-700"
                />
                <div className="flex items-center gap-2.5">
                  <div className="w-9 h-9 rounded-xl bg-teal-50 text-teal-800 flex items-center justify-center border border-teal-100">
                    <CreditCard className="w-4 h-4 text-teal-700" />
                  </div>
                  <div>
                    <span className="text-xs font-bold text-slate-900 block">Credit / Debit Card</span>
                    <span className="text-[11px] text-slate-500">Visa, Mastercard, RuPay, Amex</span>
                  </div>
                </div>
              </div>
            </label>

            {selectedMethod === 'card' && (
              <div className="px-3.5 pb-3.5 pt-2.5 border-t border-slate-100 bg-slate-50/50 space-y-2.5">
                <div>
                  <label className="text-[11px] font-semibold text-slate-600 mb-1 block">Card Number</label>
                  <input
                    type="text"
                    placeholder="4532 8920 1234 5678"
                    value={cardNumber}
                    onChange={handleCardNumberChange}
                    maxLength={19}
                    className="w-full bg-white border border-slate-200 rounded-xl px-3 min-h-[44px] text-xs font-mono-num focus:ring-2 focus:ring-teal-600 focus:outline-hidden"
                  />
                </div>

                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label className="text-[11px] font-semibold text-slate-600 mb-1 block">Expiry (MM/YY)</label>
                    <input
                      type="text"
                      placeholder="12/28"
                      value={cardExpiry}
                      onChange={handleExpiryChange}
                      maxLength={5}
                      className="w-full bg-white border border-slate-200 rounded-xl px-3 min-h-[44px] text-xs font-mono-num focus:ring-2 focus:ring-teal-600 focus:outline-hidden"
                    />
                  </div>
                  <div>
                    <label className="text-[11px] font-semibold text-slate-600 mb-1 block">CVV</label>
                    <input
                      type="password"
                      placeholder="•••"
                      value={cardCvv}
                      onChange={(e) => setCardCvv(e.target.value.slice(0, 4))}
                      maxLength={4}
                      className="w-full bg-white border border-slate-200 rounded-xl px-3 min-h-[44px] text-xs font-mono-num focus:ring-2 focus:ring-teal-600 focus:outline-hidden"
                    />
                  </div>
                </div>

                <div>
                  <label className="text-[11px] font-semibold text-slate-600 mb-1 block">Cardholder Name</label>
                  <input
                    type="text"
                    placeholder="Name as on card"
                    value={cardHolder}
                    onChange={(e) => setCardHolder(e.target.value)}
                    className="w-full bg-white border border-slate-200 rounded-xl px-3 min-h-[44px] text-xs focus:ring-2 focus:ring-teal-600 focus:outline-hidden"
                  />
                </div>
              </div>
            )}
          </div>

          {/* Option 3: Net Banking */}
          <div className={`bg-white rounded-2xl border transition-all overflow-hidden ${selectedGateway === null && selectedMethod === 'net_banking' ? 'border-teal-600 ring-1 ring-teal-600/30 shadow-xs' : 'border-slate-200 hover:border-slate-300'}`}>
            <label className="flex items-center justify-between p-3.5 cursor-pointer min-h-[56px]">
              <div className="flex items-center gap-3">
                <input
                  type="radio"
                  name="paymentMethod"
                  checked={selectedGateway === null && selectedMethod === 'net_banking'}
                  onChange={() => {
                    setSelectedGateway(null);
                    setSelectedMethod('net_banking');
                  }}
                  className="w-4 h-4 accent-teal-700"
                />
                <div className="flex items-center gap-2.5">
                  <div className="w-9 h-9 rounded-xl bg-teal-50 text-teal-800 flex items-center justify-center border border-teal-100">
                    <Building2 className="w-4 h-4 text-teal-700" />
                  </div>
                  <div>
                    <span className="text-xs font-bold text-slate-900 block">Net Banking</span>
                    <span className="text-[11px] text-slate-500">All major Indian banks supported</span>
                  </div>
                </div>
              </div>
            </label>

            {selectedMethod === 'net_banking' && (
              <div className="px-3.5 pb-3.5 pt-2.5 border-t border-slate-100 bg-slate-50/50 space-y-2">
                <label className="text-[11px] font-semibold text-slate-600 block">Select Your Bank</label>
                <select
                  value={selectedBank}
                  onChange={(e) => setSelectedBank(e.target.value)}
                  className="w-full bg-white border border-slate-200 rounded-xl px-3 min-h-[44px] text-xs font-semibold text-slate-800 focus:ring-2 focus:ring-teal-600 focus:outline-hidden"
                >
                  <option value="HDFC Bank">HDFC Bank</option>
                  <option value="ICICI Bank">ICICI Bank</option>
                  <option value="State Bank of India">State Bank of India (SBI)</option>
                  <option value="Axis Bank">Axis Bank</option>
                  <option value="Kotak Mahindra Bank">Kotak Mahindra Bank</option>
                  <option value="Punjab National Bank">Punjab National Bank</option>
                </select>
              </div>
            )}
          </div>

          {/* Option 4: Pay on Visit / Cash */}
          <div className={`bg-white rounded-2xl border transition-all overflow-hidden ${selectedGateway === null && selectedMethod === 'cash' ? 'border-teal-600 ring-1 ring-teal-600/30 shadow-xs' : 'border-slate-200 hover:border-slate-300'}`}>
            <label className="flex items-center justify-between p-3.5 cursor-pointer min-h-[56px]">
              <div className="flex items-center gap-3">
                <input
                  type="radio"
                  name="paymentMethod"
                  checked={selectedGateway === null && selectedMethod === 'cash'}
                  onChange={() => {
                    setSelectedGateway(null);
                    setSelectedMethod('cash');
                  }}
                  className="w-4 h-4 accent-teal-700"
                />
                <div className="flex items-center gap-2.5">
                  <div className="w-9 h-9 rounded-xl bg-teal-50 text-teal-800 flex items-center justify-center border border-teal-100">
                    <Banknote className="w-4 h-4 text-teal-700" />
                  </div>
                  <div>
                    <span className="text-xs font-bold text-slate-900 block">Pay on Visit (Cash / UPI)</span>
                    <span className="text-[11px] text-slate-500">Pay clinician directly upon arrival</span>
                  </div>
                </div>
              </div>
            </label>
          </div>
        </div>

        {/* Security Note */}
        <div className="bg-white rounded-2xl p-3.5 border border-slate-200/80 flex items-center gap-3">
          <div className="w-9 h-9 rounded-xl bg-teal-50 flex items-center justify-center shrink-0">
            <ShieldCheck className="w-4 h-4 text-teal-700" />
          </div>
          <div>
            <h5 className="text-xs font-bold text-slate-900 leading-tight">Safe &amp; Encrypted Checkout</h5>
            <p className="text-[11px] text-slate-500 mt-0.5">
              256-Bit SSL encryption • Instant refund on cancellation
            </p>
          </div>
        </div>

        {/* Primary Pay Button */}
        <button
          type="button"
          onClick={handlePayNow}
          disabled={isProcessing}
          className="w-full bg-teal-800 hover:bg-teal-900 disabled:opacity-60 text-white font-bold min-h-[48px] px-4 rounded-2xl shadow-md flex items-center justify-between transition-all duration-200 ease-out active:scale-[0.98] cursor-pointer"
        >
          <div className="flex items-center gap-2">
            {isProcessing ? (
              <Loader2 className="w-4 h-4 animate-spin text-white" />
            ) : (
              <Lock className="w-4 h-4 text-emerald-200" />
            )}
            <span className="text-xs uppercase tracking-wider font-bold">
              {isProcessing ? 'Processing Payment...' : `Pay ₹${totalAmount.toLocaleString('en-IN')}`}
            </span>
          </div>
          {!isProcessing && <ArrowRight className="w-4 h-4 stroke-[2.5]" />}
        </button>
      </div>
    </div>
  );
};
