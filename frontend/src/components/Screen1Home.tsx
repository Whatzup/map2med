import React, { useState, useMemo } from 'react';
import { Search, SlidersHorizontal, ChevronRight, CheckCircle2, ShieldCheck, Plus, ArrowRight, Sparkles } from 'lucide-react';
import { HeaderBar } from './HeaderBar';
import { BottomNavBar } from './BottomNavBar';
import {
  NurseDoctorIllustration,
  InjectionsCategoryIcon,
  WoundCareCategoryIcon,
  VitalsCategoryIcon,
  LabTestsCategoryIcon,
  PhysioCategoryIcon,
  ElderCareCategoryIcon,
  InjectionProcedureIllustration,
  IVDripProcedureIllustration,
  VaccineProcedureIllustration,
  IMIProcedureIllustration,
  BloodSampleIllustration,
  PhysioIllustration
} from './MedicalIllustrations';
import { useCareX } from '../context/CareXContext';
import { ServiceItem } from '../types/carex';

interface Screen1HomeProps {
  onSelectService?: (service: any) => void;
  onNavigateToCart?: () => void;
  onNavigateToTracking?: () => void;
  onAddressClick?: () => void;
  onCallSupportClick?: () => void;
  cartCount?: number;
}

export const Screen1Home: React.FC<Screen1HomeProps> = ({
  onSelectService,
  onNavigateToCart,
  onNavigateToTracking,
  onAddressClick,
  onCallSupportClick,
  cartCount = 0
}) => {
  const { services: dbServices, categories: dbCategories, addToCart, showToast, activeBooking, hasActiveBooking } = useCareX();
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string>('clinical_procedures');

  const categoriesList = useMemo(() => {
    if (dbCategories && dbCategories.length > 0) {
      return dbCategories.map(c => ({
        id: c.categoryCode,
        code: c.categoryCode,
        name: c.consumerGroupTitle || c.name || c.title,
        title: c.consumerGroupTitle || c.title,
        subtitle: c.consumerGroupSubtitle || c.description,
        iconSlug: c.iconSlug
      }));
    }
    return [
      { id: 'emergency_consult', code: 'emergency_consult', name: 'Emergency & SOS', title: 'Emergency & Teleconsultation', iconSlug: 'ic_emergency_sos' },
      { id: 'clinical_procedures', code: 'clinical_procedures', name: 'Nurse Visits', title: 'Nurse Visits & Medical Procedures', iconSlug: 'ic_clinical_proc' },
      { id: 'daily_attendant', code: 'daily_attendant', name: 'Elder & Daily Care', title: 'Elder Care & Daily Attendant', iconSlug: 'ic_daily_care' },
      { id: 'recovery_physio', code: 'recovery_physio', name: 'Post-Op & Physio', title: 'Post-Surgery Recovery & Rehab', iconSlug: 'ic_recovery_physio' },
      { id: 'diagnostics_pharmacy', code: 'diagnostics_pharmacy', name: 'Lab Tests & Meds', title: 'Lab Tests, Medicines & Hospital Help', iconSlug: 'ic_diagnostics_addons' }
    ];
  }, [dbCategories]);

  const renderCategoryIcon = (catCode: string) => {
    switch (catCode) {
      case 'emergency_consult':
      case 'ic_emergency_sos':
        return <InjectionsCategoryIcon size={34} />;
      case 'clinical_procedures':
      case 'ic_clinical_proc':
      case 'injections':
        return <InjectionsCategoryIcon size={34} />;
      case 'daily_attendant':
      case 'ic_daily_care':
      case 'elder':
        return <ElderCareCategoryIcon size={34} />;
      case 'recovery_physio':
      case 'ic_recovery_physio':
      case 'physio':
        return <PhysioCategoryIcon size={34} />;
      case 'diagnostics_pharmacy':
      case 'ic_diagnostics_addons':
      case 'lab':
        return <LabTestsCategoryIcon size={34} />;
      case 'wound':
        return <WoundCareCategoryIcon size={34} />;
      case 'vitals':
        return <VitalsCategoryIcon size={34} />;
      default:
        return <InjectionsCategoryIcon size={34} />;
    }
  };

  const renderServiceCardIllustration = (serv: ServiceItem, heightSize = 64) => {
    const cat = (serv.categoryCode || serv.category || '').toLowerCase();
    const title = (serv.laymanTitle || serv.name || serv.title || '').toLowerCase();
    const id = (serv.id || '').toLowerCase();

    if (cat === 'recovery_physio' || cat === 'physio' || title.includes('physio') || title.includes('rehab')) {
      return <PhysioIllustration size={heightSize} />;
    }
    if (cat === 'diagnostics_pharmacy' || cat === 'lab' || title.includes('lab') || title.includes('blood') || title.includes('cbc')) {
      return <BloodSampleIllustration size={heightSize} />;
    }
    if (cat === 'wound' || title.includes('wound') || title.includes('dressing') || title.includes('stitches')) {
      return <InjectionProcedureIllustration size={heightSize} />;
    }
    if (id.includes('iv') || title.includes('iv') || title.includes('drip') || title.includes('saline')) {
      return <IVDripProcedureIllustration size={heightSize} />;
    }
    if (title.includes('vaccin') || title.includes('dose')) {
      return <VaccineProcedureIllustration size={heightSize} />;
    }
    if (id.includes('im') || title.includes('im ') || title.includes('injection')) {
      return <IMIProcedureIllustration size={heightSize} />;
    }
    return <InjectionProcedureIllustration size={heightSize} />;
  };

  const displayedServices = useMemo(() => {
    if (!dbServices) return [];
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      return dbServices.filter(
        (s) =>
          (s.laymanTitle && s.laymanTitle.toLowerCase().includes(q)) ||
          (s.laymanSubtitle && s.laymanSubtitle.toLowerCase().includes(q)) ||
          (s.name && s.name.toLowerCase().includes(q)) ||
          (s.searchSynonyms && s.searchSynonyms.toLowerCase().includes(q)) ||
          (s.consumerGroupTitle && s.consumerGroupTitle.toLowerCase().includes(q)) ||
          (s.description && s.description.toLowerCase().includes(q))
      );
    }
    return dbServices.filter((s) => s.categoryCode === selectedCategory || s.category === selectedCategory || (selectedCategory === 'clinical_procedures' && s.category === 'injections'));
  }, [dbServices, searchQuery, selectedCategory]);

  const activeCategoryObj = categoriesList.find((c) => c.id === selectedCategory || c.code === selectedCategory);
  const activeCategoryName = activeCategoryObj?.title || activeCategoryObj?.name || 'Care Services';

  return (
    <div className="flex-1 flex flex-col bg-[#f8faf9] text-slate-800 text-left">
      {/* Top Header */}
      <HeaderBar onAddressClick={onAddressClick} onCallSupportClick={onCallSupportClick} />

      {/* Scrollable Content */}
      <div className="flex-1 overflow-y-auto px-3.5 py-3 space-y-3.5 scrollbar-thin pb-24">
        {/* Hero Card: Visit Confirmed (If Active Booking) */}
        {hasActiveBooking && activeBooking && !['completed', 'cancelled'].includes(activeBooking.status || '') ? (
          <div className="relative overflow-hidden rounded-2xl bg-gradient-to-r from-[#064e3b] via-[#065f46] to-[#047857] text-white p-4 shadow-lg border border-emerald-800">
            <div className="absolute -right-8 -top-8 w-36 h-36 bg-emerald-400/20 rounded-full blur-xl pointer-events-none"></div>

            <div className="relative z-10 pr-24">
              <span className="text-[10px] tracking-wider text-emerald-200/90 font-mono font-medium uppercase block">
                REF #{activeBooking.id}
              </span>

              <div className="flex items-center gap-1.5 mt-1">
                <h2 className="text-base font-extrabold tracking-tight">Visit Confirmed</h2>
                <CheckCircle2 className="w-4 h-4 text-emerald-300 fill-emerald-300/30" />
              </div>

              <p className="text-[11px] text-emerald-100 font-medium mt-0.5">
                {activeBooking.providerName || 'Care Specialist'} • On the way
              </p>

              <button
                onClick={onNavigateToTracking}
                className="mt-3 inline-flex items-center gap-1 bg-white hover:bg-emerald-50 text-emerald-900 text-[10.5px] font-bold px-3 py-1.5 rounded-full shadow-sm transition-all active:scale-95 cursor-pointer"
              >
                <span>Track / Manage Booking</span>
                <ChevronRight className="w-3 h-3 text-emerald-900" />
              </button>
            </div>

            <div className="absolute -right-1 -bottom-2 pointer-events-none transform scale-90 origin-bottom-right">
              <NurseDoctorIllustration size={110} />
            </div>
          </div>
        ) : null}

        {/* Promotional Green Tile */}
        <div className="relative overflow-hidden rounded-2xl bg-gradient-to-r from-[#022c22] via-[#064e3b] to-[#047857] text-white p-3.5 shadow-md border border-emerald-700/80 select-none">
          <div className="flex items-center justify-between gap-2 relative z-10">
            <div className="space-y-0.5 max-w-[72%]">
              <div className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-400/30 text-[8.5px] font-bold tracking-wide uppercase">
                <Sparkles className="w-2.5 h-2.5 text-emerald-300 animate-pulse shrink-0" />
                <span>India's #1 On-Demand Healthcare</span>
              </div>
              <h2 className="text-xs font-black tracking-tight text-white leading-snug">
                India's Trusted On-Demand Clinical Care at Home
              </h2>
              <p className="text-[9.5px] text-emerald-100/90 font-medium leading-tight">
                Verified RNs &amp; Paramedics at Your Doorstep in <span className="font-extrabold text-emerald-300">18 Mins</span>. Single-use sterile kits.
              </p>
            </div>

            <div className="w-11 h-11 rounded-2xl bg-emerald-900/70 border border-emerald-400/30 flex items-center justify-center shrink-0 shadow-inner relative overflow-hidden">
              <div className="absolute inset-0 bg-emerald-400/20 rounded-2xl animate-ping opacity-25"></div>
              <ShieldCheck className="w-6 h-6 text-emerald-300 drop-shadow-xs relative z-10" />
            </div>
          </div>
          <div className="absolute -right-4 -bottom-6 w-20 h-20 rounded-full bg-emerald-400/10 blur-xl pointer-events-none"></div>
        </div>

        {/* Search Bar */}
        <div className="relative flex items-center">
          <Search className="w-4 h-4 text-slate-400 absolute left-3.5 pointer-events-none" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search injections, dressing, saline, checkups..."
            className="w-full bg-white border border-slate-200/90 rounded-xl pl-9 pr-10 py-2 text-xs placeholder:text-slate-400 text-slate-800 focus:outline-none focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600 shadow-2xs font-medium"
          />
          <button
            className="absolute right-3 p-1 text-slate-400 hover:text-slate-600 cursor-pointer"
            title="Filter options"
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* Category Grid */}
        <section>
          <div className="flex items-center justify-between mb-2">
            <h3 className="text-xs font-bold text-slate-900 tracking-tight">What do you need today?</h3>
          </div>

          <div className="grid grid-cols-5 gap-1.5">
            {categoriesList.map((cat) => {
              const catCode = cat.code || cat.id;
              const isSelected = selectedCategory === catCode && !searchQuery;
              return (
                <button
                  key={catCode}
                  onClick={() => {
                    setSelectedCategory(catCode);
                    setSearchQuery('');
                  }}
                  className={`flex flex-col items-center p-1 rounded-xl transition-all border cursor-pointer ${
                    isSelected
                      ? 'bg-emerald-50 border-emerald-400 shadow-xs ring-2 ring-emerald-500/20 scale-102'
                      : 'bg-white border-slate-200/80 hover:border-slate-300 shadow-2xs hover:scale-101'
                  }`}
                  title={cat.title || cat.name}
                >
                  <div className="flex items-center justify-center mb-1 drop-shadow-xs">
                    {renderCategoryIcon(cat.iconSlug || catCode)}
                  </div>
                  <span className={`text-[8.5px] leading-tight text-center break-words w-full px-0.5 ${
                    isSelected ? 'font-bold text-emerald-900' : 'font-semibold text-slate-700'
                  }`}>
                    {cat.name}
                  </span>
                </button>
              );
            })}
          </div>
        </section>

        {/* Services for Selected Category */}
        <section className="relative">
          <div className="flex items-center justify-between mb-1.5">
            <div>
              <h3 className="text-xs font-bold text-slate-900 tracking-tight">
                {searchQuery ? `Search Results (${displayedServices.length})` : `Services for ${activeCategoryName}`}
              </h3>
              <p className="text-[9.5px] text-slate-500 font-medium">Doorstep Clinical Visits • Certified Specialists</p>
            </div>
            {cartCount > 0 && (
              <button
                onClick={onNavigateToCart}
                className="text-[10px] font-bold text-emerald-800 hover:underline flex items-center gap-0.5"
              >
                <span>View Cart ({cartCount})</span>
                <ArrowRight className="w-3 h-3" />
              </button>
            )}
          </div>

          {displayedServices.length === 0 ? (
            <div className="bg-white rounded-xl p-4 text-center border border-slate-200 text-slate-600 text-xs font-medium">
              No services found for "{searchQuery}". Try searching for injection, dressing, or vitals.
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-2">
              {displayedServices.map((serv: any, index: number) => {
                const isLastCard = index === displayedServices.length - 1;
                const displayTitle = serv.laymanTitle || serv.name || serv.title;
                const displaySubtitle = serv.laymanSubtitle || serv.subCategoryName || serv.subtitle || 'Home Visit Care';

                return (
                  <div
                    key={serv.id}
                    className="relative bg-white rounded-xl p-2.5 border border-slate-200/80 shadow-2xs flex flex-col justify-between hover:border-emerald-300 hover:shadow-xs transition-all group"
                  >
                    <div className="w-full h-20 rounded-lg flex items-center justify-center overflow-hidden mb-2 relative shadow-2xs bg-slate-50">
                      {renderServiceCardIllustration(serv, 56)}
                    </div>

                    <div>
                      <h4 className="text-[11px] font-bold text-slate-900 leading-tight line-clamp-2">
                        {displayTitle}
                      </h4>
                      <p className="text-[9px] text-slate-500 line-clamp-2 mt-0.5">
                        {displaySubtitle}
                      </p>
                    </div>

                    <div className="mt-2.5 flex items-center justify-between gap-1 pt-1 border-t border-slate-100">
                      <div>
                        <span className="text-xs font-black text-slate-900">₹{serv.price}</span>
                        <span className="text-[9px] text-slate-400 font-normal"> /{serv.baseAmountLabel?.replace('per ', '') || 'visit'}</span>
                      </div>

                      <div className="relative">
                        <button
                          onClick={() => {
                            if (hasActiveBooking && activeBooking && !['completed', 'cancelled'].includes(activeBooking.status || '')) {
                              showToast('Active Visit In Progress', 'You cannot book another visit until your current visit is completed or cancelled.', 'warning');
                              onNavigateToTracking?.();
                              return;
                            }
                            onSelectService?.(serv);
                            addToCart(serv);
                            onNavigateToCart?.();
                          }}
                          className="bg-[#084d3e] hover:bg-[#064034] active:scale-95 text-white text-[10px] font-bold px-2.5 py-1 rounded-md transition-all shadow-2xs flex items-center gap-1 cursor-pointer"
                        >
                          <Plus className="w-2.5 h-2.5" />
                          <span>Book Now</span>
                        </button>

                        {isLastCard && index === 3 && (
                          <div
                            onClick={() => {
                              onSelectService?.(serv);
                              onNavigateToCart?.();
                            }}
                            className="absolute -bottom-4 -right-2 z-30 cursor-pointer animate-bounce pointer-events-auto"
                            title="Click to proceed to Cart"
                          >
                            <div className="relative flex items-center justify-center">
                              <span className="absolute w-8 h-8 rounded-full bg-emerald-500/30 animate-ping"></span>
                              <svg width="42" height="42" viewBox="0 0 100 100" fill="none" xmlns="http://www.w3.org/2000/svg">
                                <circle cx="50" cy="50" r="42" fill="#0284c7" fillOpacity="0.15" />
                                <circle cx="50" cy="50" r="28" fill="#0369a1" fillOpacity="0.25" />
                                <path
                                  d="M48 20 C48 16 54 16 54 20 L54 50 L60 50 C65 50 68 54 68 58 L68 64 C68 76 58 84 46 84 C36 84 28 78 28 66 L28 54 C28 48 34 46 38 50 L42 54 L42 20 C42 16 48 16 48 20 Z"
                                  fill="#fed7aa"
                                  stroke="#c2410c"
                                  strokeWidth="3"
                                  strokeLinejoin="round"
                                />
                              </svg>
                            </div>
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Trust & Safety Banner */}
        <div className="bg-emerald-50/70 border border-emerald-200/80 rounded-xl p-3 flex items-center gap-2.5 shadow-2xs">
          <div className="w-8 h-8 rounded-lg bg-emerald-700 text-white flex items-center justify-center shrink-0 shadow-xs">
            <ShieldCheck className="w-5 h-5 text-emerald-100" />
          </div>
          <div className="text-left">
            <h5 className="text-[11px] font-bold text-emerald-950 leading-tight">
              Safe. Reliable. At Your Doorstep.
            </h5>
            <p className="text-[9.5px] text-emerald-800/80 leading-snug mt-0.5 font-medium">
              Verified professionals • Hygienic kits • Care you can trust
            </p>
          </div>
        </div>
      </div>

      {/* Bottom Nav */}
      <BottomNavBar activeTab="home" onTabChange={(t) => t === 'orders' ? onNavigateToTracking?.() : undefined} />
    </div>
  );
};
