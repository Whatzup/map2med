import React, { useState, useEffect, useRef } from 'react';
import { useCareX } from '../../context/CareXContext';
import { api } from '../../api/client';
import { getDisplayAge } from '../../lib/dateUtils';
import { FamilyMemberProfile } from '../../types/carex';
import { HeaderBar } from '../flow/HeaderBar';
import { MediaThumb } from '../flow/MedicalIllustrations';
import {
  HeartPulse,
  MapPin,
  User,
  Users,
  FileText,
  ChevronDown,
  ChevronUp,
  ShieldCheck,
  Download,
  Eye,
  Plus,
  Edit3,
  X,
  AlertTriangle,
  FileCheck,
  LogOut,
  Camera,
  Check,
  Trash2,
  Loader2,
  Activity,
  RefreshCw,
  MessageSquarePlus,
  ChevronRight,
  Lock,
  Upload,
  Stethoscope,
} from 'lucide-react';
import { AppFeedbackModal } from '../modals/AppFeedbackModal';

const FAMILY_RELATIONSHIPS = ['Father', 'Mother', 'Spouse', 'Child', 'Other'] as const;

export const PatientPortalView: React.FC = () => {
  const {
    patientUser,
    patientVitals,
    familyMembers,
    isLoadingMedicalRecords,
    refreshPatientMedicalRecords,
    updatePatientProfile,
    addPatientPrescription,
    deletePatientPrescription,
    addFamilyMember,
    editFamilyMember,
    removeFamilyMember,
    showToast,
    logout,
    savedAddresses,
    selectedAddress,
    setSelectedAddress,
    setPrimaryAddress,
    deleteSavedAddress,
    openAddressModal,
  } = useCareX();

  // Accordion state - ALL COLLAPSED BY DEFAULT
  const [openSections, setOpenSections] = useState<Record<string, boolean>>({
    personal: false,
    addresses: false,
    family: false,
    allergies: false,
    medicalHistory: false,
    prescriptions: false,
    vitals: false,
  });

  const toggleSection = (sectionKey: string) => {
    setOpenSections((prev) => ({
      ...prev,
      [sectionKey]: !prev[sectionKey],
    }));
  };

  // Modals state
  const [isLogoutConfirmOpen, setIsLogoutConfirmOpen] = useState(false);
  const [isAppFeedbackOpen, setIsAppFeedbackOpen] = useState(false);
  const [isEditProfileOpen, setIsEditProfileOpen] = useState(false);

  // Edit Profile Form State (zero hardcoded defaults)
  const [editName, setEditName] = useState(patientUser.name || '');
  const [editEmail, setEditEmail] = useState(patientUser.email || '');
  const [editPhone, setEditPhone] = useState(patientUser.phone || '');
  const [editAddress, setEditAddress] = useState(patientUser.address || '');
  const [editAvatar, setEditAvatar] = useState(patientUser.avatar || '');
  const [editGender, setEditGender] = useState<string>(patientUser.gender || '');
  const [editDob, setEditDob] = useState(patientUser.dateOfBirth || '');
  const [editBloodGroup, setEditBloodGroup] = useState(patientUser.bloodGroup || '');
  const [editAllergies, setEditAllergies] = useState(patientUser.allergies || '');
  const [editMedicalHistory, setEditMedicalHistory] = useState(patientUser.medicalHistory || '');
  const [editEmergencyName, setEditEmergencyName] = useState(patientUser.emergencyContact?.name || '');
  const [editEmergencyRel, setEditEmergencyRel] = useState(patientUser.emergencyContact?.relationship || '');
  const [editEmergencyPhone, setEditEmergencyPhone] = useState(patientUser.emergencyContact?.phone || '');
  const [editInsuranceProvider, setEditInsuranceProvider] = useState(patientUser.insuranceProvider || '');
  const [editInsurancePolicy, setEditInsurancePolicy] = useState(patientUser.insurancePolicyNumber || '');
  const [isSavingProfile, setIsSavingProfile] = useState(false);

  // Inline Allergies & Medical History Editors
  const [isEditingAllergies, setIsEditingAllergies] = useState(false);
  const [inlineAllergies, setInlineAllergies] = useState(patientUser.allergies || '');
  const [isSavingAllergies, setIsSavingAllergies] = useState(false);

  const [isEditingMedHistory, setIsEditingMedHistory] = useState(false);
  const [inlineMedHistory, setInlineMedHistory] = useState(patientUser.medicalHistory || '');
  const [inlineInsProvider, setInlineInsProvider] = useState(patientUser.insuranceProvider || '');
  const [inlineInsPolicy, setInlineInsPolicy] = useState(patientUser.insurancePolicyNumber || '');
  const [isSavingMedHistory, setIsSavingMedHistory] = useState(false);

  // Family Member Form Modal State
  const [isFamilyModalOpen, setIsFamilyModalOpen] = useState(false);
  const [editingMember, setEditingMember] = useState<FamilyMemberProfile | null>(null);
  const [famName, setFamName] = useState('');
  const [famRelation, setFamRelation] = useState<string>('Mother');
  const [famDob, setFamDob] = useState('');
  const [famAge, setFamAge] = useState('');
  const [famGender, setFamGender] = useState('');
  const [famBloodGroup, setFamBloodGroup] = useState('');
  const [famAllergies, setFamAllergies] = useState('');
  const [famMedicalHistory, setFamMedicalHistory] = useState('');
  const [isSavingFamilyMember, setIsSavingFamilyMember] = useState(false);
  const [deletingMemberId, setDeletingMemberId] = useState<string | null>(null);

  // Prescription Upload Modal State
  const [isUploadDocOpen, setIsUploadDocOpen] = useState(false);
  const [uploadTargetMemberId, setUploadTargetMemberId] = useState<string>('');
  const [selectedRxFile, setSelectedRxFile] = useState<File | null>(null);
  const rxFileInputRef = useRef<HTMLInputElement>(null);
  const [newDocName, setNewDocName] = useState('');
  const [newDocDoctor, setNewDocDoctor] = useState('');
  const [newDocDosage, setNewDocDosage] = useState('');
  const [newDocFrequency, setNewDocFrequency] = useState('');
  const [newDocNotes, setNewDocNotes] = useState('');
  const [isUploadingDoc, setIsUploadingDoc] = useState(false);
  const [deletingRxId, setDeletingRxId] = useState<string | null>(null);

  // Address actions loading state
  const [updatingPrimaryAddrId, setUpdatingPrimaryAddrId] = useState<string | null>(null);
  const [deletingAddrId, setDeletingAddrId] = useState<string | null>(null);

  const syncEditFieldsFromUser = () => {
    setEditName(patientUser.name || '');
    setEditEmail(patientUser.email || '');
    setEditPhone(patientUser.phone || '');
    setEditAddress(patientUser.address || '');
    setEditAvatar(patientUser.avatar || '');
    setEditDob(patientUser.dateOfBirth || '');
    setEditGender(patientUser.gender || '');
    setEditBloodGroup(patientUser.bloodGroup || '');
    setEditAllergies(patientUser.allergies || '');
    setEditMedicalHistory(patientUser.medicalHistory || '');
    setEditEmergencyName(patientUser.emergencyContact?.name || '');
    setEditEmergencyRel(patientUser.emergencyContact?.relationship || '');
    setEditEmergencyPhone(patientUser.emergencyContact?.phone || '');
    setEditInsuranceProvider(patientUser.insuranceProvider || '');
    setEditInsurancePolicy(patientUser.insurancePolicyNumber || '');
  };

  useEffect(() => {
    if (!isEditProfileOpen) {
      syncEditFieldsFromUser();
    }
    if (!isEditingAllergies) {
      setInlineAllergies(patientUser.allergies || '');
    }
    if (!isEditingMedHistory) {
      setInlineMedHistory(patientUser.medicalHistory || '');
      setInlineInsProvider(patientUser.insuranceProvider || '');
      setInlineInsPolicy(patientUser.insurancePolicyNumber || '');
    }
  }, [patientUser, isEditProfileOpen, isEditingAllergies, isEditingMedHistory]);

  useEffect(() => {
    if (patientUser.id) {
      refreshPatientMedicalRecords();
    }
  }, [
    patientUser.id,
    openSections.family,
    openSections.allergies,
    openSections.medicalHistory,
    openSections.prescriptions,
    openSections.vitals,
    refreshPatientMedicalRecords,
  ]);

  const openEditProfileModal = () => {
    syncEditFieldsFromUser();
    setIsEditProfileOpen(true);
  };

  const handlePatientAvatarChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 10 * 1024 * 1024) {
      showToast('File Too Large', 'Please select an image smaller than 10MB.', 'warning');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result !== 'string') return;
      const rawDataUrl = reader.result;
      const img = new Image();
      img.onload = () => {
        try {
          const maxDim = 360;
          const scale = Math.min(1, maxDim / Math.max(img.width || maxDim, img.height || maxDim));
          const w = Math.max(1, Math.round((img.width || maxDim) * scale));
          const h = Math.max(1, Math.round((img.height || maxDim) * scale));
          const canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext('2d');
          if (ctx) {
            ctx.drawImage(img, 0, 0, w, h);
            setEditAvatar(canvas.toDataURL('image/jpeg', 0.82));
          } else {
            setEditAvatar(rawDataUrl);
          }
        } catch {
          setEditAvatar(rawDataUrl);
        }
        showToast('Photo Ready', 'Click Save to update your profile photo.', 'info');
      };
      img.onerror = () => {
        setEditAvatar(rawDataUrl);
        showToast('Photo Ready', 'Click Save to update your profile photo.', 'info');
      };
      img.src = rawDataUrl;
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSavingProfile) return;
    setIsSavingProfile(true);
    try {
      const calculatedAge = editDob ? getDisplayAge(editDob, patientUser.age, 0) : (patientUser.age || 0);
      await updatePatientProfile({
        name: editName.trim(),
        email: editEmail.trim(),
        phone: editPhone.trim(),
        address: editAddress.trim(),
        avatar: editAvatar,
        age: calculatedAge,
        gender: editGender,
        dateOfBirth: editDob,
        bloodGroup: editBloodGroup,
        allergies: editAllergies.trim(),
        medicalHistory: editMedicalHistory.trim(),
        emergencyContact: {
          name: editEmergencyName.trim(),
          relationship: editEmergencyRel.trim(),
          phone: editEmergencyPhone.trim(),
        },
        insuranceProvider: editInsuranceProvider.trim(),
        insurancePolicyNumber: editInsurancePolicy.trim(),
      });
      setIsEditProfileOpen(false);
      showToast('Profile Updated', 'Your profile details have been saved.', 'success');
    } finally {
      setIsSavingProfile(false);
    }
  };

  const handleSaveInlineAllergies = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSavingAllergies) return;
    setIsSavingAllergies(true);
    try {
      await updatePatientProfile({ allergies: inlineAllergies.trim() });
      setIsEditingAllergies(false);
      showToast('Allergies Updated', 'Drug allergies saved to your medical chart.', 'success');
    } finally {
      setIsSavingAllergies(false);
    }
  };

  const handleSaveInlineMedHistory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSavingMedHistory) return;
    setIsSavingMedHistory(true);
    try {
      await updatePatientProfile({
        medicalHistory: inlineMedHistory.trim(),
        insuranceProvider: inlineInsProvider.trim(),
        insurancePolicyNumber: inlineInsPolicy.trim(),
      });
      setIsEditingMedHistory(false);
      showToast('Medical History Saved', 'Your health history & insurance notes have been updated.', 'success');
    } finally {
      setIsSavingMedHistory(false);
    }
  };

  const openFamilyMemberModal = (member?: FamilyMemberProfile) => {
    if (member) {
      setEditingMember(member);
      setFamName(member.name || '');
      setFamRelation(member.relationship || 'Mother');
      setFamDob(member.dateOfBirth || '');
      setFamAge(member.age ? String(member.age) : '');
      setFamGender(member.gender || '');
      setFamBloodGroup(member.bloodGroup || '');
      setFamAllergies(member.allergies || '');
      setFamMedicalHistory(member.medicalHistory || '');
    } else {
      setEditingMember(null);
      setFamName('');
      setFamRelation('Mother');
      setFamDob('');
      setFamAge('');
      setFamGender('');
      setFamBloodGroup('');
      setFamAllergies('');
      setFamMedicalHistory('');
    }
    setIsFamilyModalOpen(true);
  };

  const handleSaveFamilyMember = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!famName.trim() || isSavingFamilyMember) return;
    setIsSavingFamilyMember(true);
    try {
      const parsedAge = famDob
        ? getDisplayAge(famDob, parseInt(famAge, 10) || 0, 0)
        : (parseInt(famAge, 10) || 0);
      const payload = {
        name: famName.trim(),
        relationship: famRelation,
        dateOfBirth: famDob || undefined,
        age: parsedAge > 0 ? parsedAge : undefined,
        gender: famGender || undefined,
        bloodGroup: famBloodGroup || undefined,
        allergies: famAllergies.trim() || undefined,
        medicalHistory: famMedicalHistory.trim() || undefined,
      };
      if (editingMember) {
        await editFamilyMember(editingMember.id, payload);
        showToast('Family Member Updated', `${famName.trim()} (${famRelation}) saved.`, 'success');
      } else {
        await addFamilyMember(payload);
        showToast('Family Member Added', `${famName.trim()} (${famRelation}) added to your profile.`, 'success');
      }
      setIsFamilyModalOpen(false);
    } catch (err: any) {
      showToast('Save Failed', err?.message || 'Unable to save family member profile.', 'error');
    } finally {
      setIsSavingFamilyMember(false);
    }
  };

  const handleDeleteFamilyMember = async (member: FamilyMemberProfile) => {
    if (deletingMemberId) return;
    setDeletingMemberId(member.id);
    try {
      await removeFamilyMember(member.id);
      showToast('Member Removed', `${member.name} has been removed from your family profiles.`, 'info');
    } catch (err: any) {
      showToast('Delete Failed', err?.message || 'Unable to remove family member profile.', 'error');
    } finally {
      setDeletingMemberId(null);
    }
  };

  const resetUploadModal = () => {
    setUploadTargetMemberId('');
    setSelectedRxFile(null);
    setNewDocName('');
    setNewDocDoctor('');
    setNewDocDosage('');
    setNewDocFrequency('');
    setNewDocNotes('');
  };

  const handleUploadDocumentSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const resolvedTitle =
      newDocName.trim() ||
      (selectedRxFile ? selectedRxFile.name.replace(/\.[^/.]+$/, '') : '');
    if (!resolvedTitle || isUploadingDoc) {
      showToast('Document Required', 'Please select a prescription file or enter a document title.', 'warning');
      return;
    }

    setIsUploadingDoc(true);
    try {
      if (selectedRxFile) {
        if (selectedRxFile.size > 10 * 1024 * 1024) {
          showToast('File Too Large', 'Prescription file must be under 10 MB.', 'warning');
          setIsUploadingDoc(false);
          return;
        }
        const formData = new FormData();
        formData.append('file', selectedRxFile);
        if (patientUser.id) formData.append('patientId', patientUser.id);
        if (uploadTargetMemberId) formData.append('familyMemberId', uploadTargetMemberId);
        formData.append('medicationName', resolvedTitle);
        if (newDocDoctor.trim()) formData.append('doctor', newDocDoctor.trim());
        if (newDocDosage.trim()) formData.append('dosage', newDocDosage.trim());
        if (newDocFrequency.trim()) formData.append('frequency', newDocFrequency.trim());
        if (newDocNotes.trim()) formData.append('instructions', newDocNotes.trim());

        await api.uploadPrescriptionFile(formData);
        await refreshPatientMedicalRecords();
      } else {
        await addPatientPrescription(
          resolvedTitle,
          newDocDoctor.trim() || 'Attending Physician',
          {
            dosage: newDocDosage.trim() || undefined,
            frequency: newDocFrequency.trim() || undefined,
            instructions: newDocNotes.trim() || undefined,
            familyMemberId: uploadTargetMemberId || undefined,
          }
        );
      }

      setIsUploadDocOpen(false);
      resetUploadModal();
      showToast('Prescription Saved', 'Prescription record saved to your MySQL chart.', 'success');
    } catch (err: any) {
      showToast('Upload Failed', err?.message || 'Could not upload prescription.', 'error');
    } finally {
      setIsUploadingDoc(false);
    }
  };

  const handleDeletePrescription = async (rxId: string) => {
    if (deletingRxId) return;
    setDeletingRxId(rxId);
    try {
      await deletePatientPrescription(rxId);
      showToast('Prescription Deleted', 'Prescription removed from your records.', 'info');
    } catch (err: any) {
      showToast('Delete Failed', err?.message || 'Unable to delete prescription.', 'error');
    } finally {
      setDeletingRxId(null);
    }
  };

  const handleMakePrimaryAddress = async (e: React.MouseEvent, addressId: string) => {
    e.stopPropagation();
    if (updatingPrimaryAddrId) return;
    setUpdatingPrimaryAddrId(addressId);
    try {
      await setPrimaryAddress(addressId);
    } catch {
      // toast already handled in context
    } finally {
      setUpdatingPrimaryAddrId(null);
    }
  };

  const handleDeleteAddress = async (e: React.MouseEvent, addressId: string) => {
    e.stopPropagation();
    if (deletingAddrId) return;
    setDeletingAddrId(addressId);
    try {
      await deleteSavedAddress(addressId);
    } catch {
      // toast already handled in context
    } finally {
      setDeletingAddrId(null);
    }
  };

  const addressList =
    savedAddresses && savedAddresses.length > 0
      ? savedAddresses
      : patientUser.address
      ? [
          {
            id: 'addr-profile',
            label: 'HOME',
            address: patientUser.address,
            landmark: patientUser.landmark,
            latitude: patientUser.latitude,
            longitude: patientUser.longitude,
            isDefault: true,
            isPrimary: true,
          },
        ]
      : [];

  const computedDisplayAge = getDisplayAge(patientUser.dateOfBirth, patientUser.age, 0);
  const emergencyName = (patientUser.emergencyContact?.name || '').trim();
  const emergencyRel = (patientUser.emergencyContact?.relationship || '').trim();
  const emergencyPhone = (patientUser.emergencyContact?.phone || '').trim();
  const hasEmergencyInfo = Boolean(emergencyName || emergencyPhone || emergencyRel);
  const visitNotes = patientUser.visitMedicalHistory || [];
  const prescriptions = patientUser.prescriptions || [];

  return (
    <div className="flex-1 flex flex-col bg-[#f6f8f7] text-slate-800 text-left min-h-screen pb-32">
      {/* Top Header — unified address modal entry point */}
      <HeaderBar
        currentAddress={patientUser.address}
        onAddressClick={() => openAddressModal(false)}
        onCallSupportClick={() => {
          showToast('24/7 Helpline', 'Connecting you to 1-800-MAP2MEDIC support triage...', 'info');
        }}
      />

      <div className="flex-1 px-3.5 sm:px-6 py-5 space-y-3.5 max-w-5xl mx-auto w-full">
        {/* TOP PATIENT PROFILE HEADER CARD (SINGLE EDIT ACTION) */}
        <div className="bg-white rounded-2xl border border-slate-200/80 p-4 sm:p-5 shadow-2xs space-y-4">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-3.5 min-w-0 flex-1">
              <div className="relative shrink-0">
                {patientUser.avatar ? (
                  <MediaThumb
                    src={patientUser.avatar}
                    alt={patientUser.name || 'Patient'}
                    className="w-16 h-16 sm:w-18 sm:h-18 rounded-2xl border-2 border-emerald-600 shadow-xs"
                  />
                ) : (
                  <div className="w-16 h-16 sm:w-18 sm:h-18 rounded-2xl bg-gradient-to-br from-[#084d3e] to-[#047857] text-white font-extrabold text-xl flex items-center justify-center border-2 border-emerald-500 shadow-xs">
                    {patientUser.name ? (
                      patientUser.name
                        .split(' ')
                        .map((n) => n[0])
                        .join('')
                        .substring(0, 2)
                        .toUpperCase()
                    ) : (
                      <User className="w-7 h-7" />
                    )}
                  </div>
                )}
                <span
                  className="absolute -bottom-0.5 -right-0.5 w-4 h-4 bg-emerald-500 border-2 border-white rounded-full"
                  title="Active Patient"
                />
              </div>

              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <h1 className="text-base sm:text-lg font-extrabold text-slate-900 font-heading truncate">
                    {patientUser.name || 'My Profile'}
                  </h1>
                  <span className="px-2 py-0.5 rounded-lg text-[10px] font-bold bg-emerald-50 text-emerald-800 border border-emerald-200 whitespace-nowrap shrink-0">
                    Verified Patient
                  </span>
                </div>

                <p className="text-xs text-slate-500 mt-1 flex flex-wrap items-center gap-1.5">
                  <span className="font-mono-num">{patientUser.phone || 'Phone not set'}</span>
                  {patientUser.email && (
                    <>
                      <span>•</span>
                      <span className="truncate max-w-[180px] sm:max-w-xs">{patientUser.email}</span>
                    </>
                  )}
                </p>

                <p className="text-xs text-slate-600 mt-1 flex items-center gap-1.5 truncate">
                  <MapPin className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                  <span className="truncate">{patientUser.address || 'Address not set'}</span>
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={openEditProfileModal}
              className="shrink-0 min-h-[44px] px-3.5 rounded-xl border border-slate-200 hover:border-emerald-300 bg-slate-50 hover:bg-emerald-50 text-slate-700 hover:text-emerald-800 text-xs font-bold flex items-center gap-1.5 transition-all duration-200 ease-out shadow-2xs cursor-pointer active:scale-[0.97]"
              title="Edit Profile Details"
            >
              <Edit3 className="w-3.5 h-3.5 text-emerald-700" />
              <span>Edit</span>
            </button>
          </div>
        </div>

        {/* ACCORDION 1: PERSONAL INFORMATION (NO DUPLICATE EDIT BUTTON, ZERO MOCK DEFAULTS) */}
        <div className="bg-white rounded-2xl border border-slate-200/90 shadow-2xs overflow-hidden transition-all">
          <button
            type="button"
            onClick={() => toggleSection('personal')}
            className="w-full min-h-[56px] px-4 py-3.5 flex items-center justify-between text-left cursor-pointer hover:bg-slate-50/80 transition-colors"
          >
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-10 h-10 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-700 flex items-center justify-center shrink-0">
                <User className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <h2 className="text-xs sm:text-sm font-extrabold text-slate-900 tracking-tight">
                  Personal Information
                </h2>
                <p className="text-[11px] text-slate-500 font-medium truncate">
                  Identity, age, gender &amp; emergency contact
                </p>
              </div>
            </div>

            <div className="w-8 h-8 rounded-lg bg-slate-100 flex items-center justify-center text-slate-500 shrink-0">
              {openSections.personal ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
            </div>
          </button>

          {openSections.personal && (
            <div className="px-4 pb-4 pt-2 border-t border-slate-100 space-y-3 animate-in fade-in duration-150">
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 sm:gap-3 text-xs">
                <div className="p-3 rounded-xl bg-slate-50 border border-slate-100 space-y-1">
                  <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block">Full Name</span>
                  <p className="font-bold text-slate-900 truncate">{patientUser.name || 'Not provided'}</p>
                </div>

                <div className="p-3 rounded-xl bg-slate-50 border border-slate-100 space-y-1">
                  <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block">Primary Phone</span>
                  <p className="font-bold text-slate-900 font-mono-num truncate">{patientUser.phone || 'Not provided'}</p>
                </div>

                <div className="p-3 rounded-xl bg-slate-50 border border-slate-100 space-y-1">
                  <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block">Email Address</span>
                  <p className="font-bold text-slate-900 truncate">{patientUser.email || 'Not provided'}</p>
                </div>

                <div className="p-3 rounded-xl bg-slate-50 border border-slate-100 space-y-1">
                  <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block">Age &amp; Gender</span>
                  <p className="font-bold text-slate-900 font-mono-num">
                    {computedDisplayAge > 0 ? `${computedDisplayAge} Yrs` : 'Not set'} • {patientUser.gender || 'Not set'}
                  </p>
                </div>

                <div className="p-3 rounded-xl bg-slate-50 border border-slate-100 space-y-1">
                  <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block">Date of Birth</span>
                  <p className="font-bold text-slate-900 font-mono-num">{patientUser.dateOfBirth || 'Not provided'}</p>
                </div>

                <div className="p-3 rounded-xl bg-slate-50 border border-slate-100 space-y-1">
                  <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block">Blood Group</span>
                  <p className="font-bold text-emerald-800 font-mono-num">{patientUser.bloodGroup || 'Not set'}</p>
                </div>

                <div className="p-3 rounded-xl bg-slate-50 border border-slate-100 col-span-2 sm:col-span-3 space-y-1">
                  <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block">
                    Designated Emergency Contact
                  </span>
                  {hasEmergencyInfo ? (
                    <p className="font-bold text-slate-900 flex flex-wrap items-center gap-x-2">
                      <span>{emergencyName || 'Emergency Contact'}</span>
                      {emergencyRel && (
                        <span className="text-slate-500 font-semibold">({emergencyRel})</span>
                      )}
                      {emergencyPhone && (
                        <span className="font-mono-num text-emerald-800 font-bold">{emergencyPhone}</span>
                      )}
                    </p>
                  ) : (
                    <p className="font-medium text-slate-400">Not provided</p>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>

        {/* ACCORDION 2: SAVED DELIVERY ADDRESSES (UNIFIED MODAL + MAKE PRIMARY) */}
        <div className="bg-white rounded-2xl border border-slate-200/90 shadow-2xs overflow-hidden transition-all">
          <button
            type="button"
            onClick={() => toggleSection('addresses')}
            className="w-full min-h-[56px] px-4 py-3.5 flex items-center justify-between text-left cursor-pointer hover:bg-slate-50/80 transition-colors"
          >
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-10 h-10 rounded-xl bg-teal-50 border border-teal-200 text-teal-700 flex items-center justify-center shrink-0">
                <MapPin className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <h2 className="text-xs sm:text-sm font-extrabold text-slate-900 truncate">
                    Saved Delivery Addresses
                  </h2>
                  <span className="px-2 py-0.5 rounded-md text-[10px] font-bold font-mono-num bg-teal-50 text-teal-800 border border-teal-200 whitespace-nowrap shrink-0">
                    {addressList.length} Saved
                  </span>
                </div>
                <p className="text-[11px] text-slate-500 font-medium truncate">
                  Doorstep locations for nurse &amp; medic dispatch
                </p>
              </div>
            </div>

            <div className="w-8 h-8 rounded-lg bg-slate-100 flex items-center justify-center text-slate-500 shrink-0">
              {openSections.addresses ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
            </div>
          </button>

          {openSections.addresses && (
            <div className="px-4 pb-4 pt-2 border-t border-slate-100 space-y-3.5 animate-in fade-in duration-150">
              <div className="flex items-center justify-between gap-2 pt-1">
                <p className="text-xs text-slate-600 font-medium">
                  Mark your primary delivery address or switch location for upcoming visits:
                </p>
                <button
                  type="button"
                  onClick={() => openAddressModal(true)}
                  className="min-h-[40px] px-3.5 py-2 bg-[#084d3e] hover:bg-[#063f33] text-white text-xs font-bold rounded-xl flex items-center gap-1.5 transition-all cursor-pointer shadow-2xs active:scale-[0.97] shrink-0"
                >
                  <Plus className="w-3.5 h-3.5 stroke-[2.5]" />
                  <span>Add Address</span>
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {addressList.length === 0 ? (
                  <div className="sm:col-span-2 p-4 rounded-xl border border-dashed border-slate-200 bg-slate-50 text-center text-xs text-slate-500">
                    No saved delivery addresses yet. Tap <strong>Add Address</strong> above to save your location.
                  </div>
                ) : (
                  addressList.map((addr) => {
                    const isPrimary = Boolean(addr.isPrimary ?? addr.isDefault);
                    const isSelected = selectedAddress?.id === addr.id || (!selectedAddress && isPrimary);
                    const canModify = addr.id !== 'addr-profile';

                    return (
                      <div
                        key={addr.id}
                        onClick={() => {
                          setSelectedAddress?.(addr);
                          showToast('Active Address Selected', `Delivering visits to ${addr.label}.`, 'success');
                        }}
                        className={`p-3.5 rounded-xl border transition-all flex flex-col justify-between gap-2.5 cursor-pointer ${
                          isSelected
                            ? 'border-emerald-500 bg-emerald-50/60 shadow-2xs'
                            : 'border-slate-200 bg-white hover:border-slate-300'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex items-start gap-2.5 min-w-0 flex-1">
                            <div
                              className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 mt-0.5 ${
                                isSelected ? 'bg-emerald-600 text-white' : 'bg-slate-100 text-slate-600'
                              }`}
                            >
                              <MapPin className="w-4 h-4" />
                            </div>
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1.5 flex-wrap">
                                <span className="text-[10px] font-black tracking-wider uppercase text-emerald-950 bg-emerald-100 px-1.5 py-0.5 rounded border border-emerald-200 whitespace-nowrap shrink-0">
                                  {addr.label}
                                </span>
                                {isPrimary && (
                                  <span className="text-[10px] font-extrabold text-emerald-900 bg-emerald-100/80 border border-emerald-300 px-1.5 py-0.5 rounded whitespace-nowrap shrink-0">
                                    Primary
                                  </span>
                                )}
                              </div>
                              <p className="text-xs font-medium text-slate-800 mt-1.5 leading-snug line-clamp-2">
                                {addr.address}
                              </p>
                              {addr.landmark && (
                                <p className="text-[11px] text-slate-500 mt-0.5 truncate">
                                  Landmark: {addr.landmark}
                                </p>
                              )}
                            </div>
                          </div>

                          <span
                            className={`px-2 py-1 rounded-lg text-[10.5px] font-bold transition-all whitespace-nowrap shrink-0 ${
                              isSelected
                                ? 'bg-emerald-600 text-white shadow-2xs'
                                : 'border border-slate-200 text-slate-600 bg-slate-50'
                            }`}
                          >
                            {isSelected ? 'Selected ✓' : 'Use'}
                          </span>
                        </div>

                        {canModify && (
                          <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-200/70">
                            {!isPrimary && (
                              <button
                                type="button"
                                disabled={updatingPrimaryAddrId === addr.id}
                                onClick={(e) => handleMakePrimaryAddress(e, addr.id)}
                                className="min-h-[32px] px-2.5 py-1 rounded-lg border border-emerald-300 bg-white hover:bg-emerald-50 text-emerald-800 text-[11px] font-bold cursor-pointer inline-flex items-center gap-1 disabled:opacity-60"
                              >
                                {updatingPrimaryAddrId === addr.id && (
                                  <Loader2 className="w-3 h-3 animate-spin" />
                                )}
                                <span>Make Primary</span>
                              </button>
                            )}
                            {addressList.length > 1 && (
                              <button
                                type="button"
                                disabled={deletingAddrId === addr.id}
                                onClick={(e) => handleDeleteAddress(e, addr.id)}
                                title="Delete address"
                                className="min-h-[32px] px-2.5 py-1 rounded-lg border border-rose-200 bg-white hover:bg-rose-50 text-rose-700 text-[11px] font-bold cursor-pointer inline-flex items-center gap-1 disabled:opacity-60"
                              >
                                {deletingAddrId === addr.id ? (
                                  <Loader2 className="w-3 h-3 animate-spin" />
                                ) : (
                                  <Trash2 className="w-3 h-3" />
                                )}
                                <span>Remove</span>
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          )}
        </div>

        {/* ACCORDION 3: FAMILY MEMBER PROFILES */}
        <div className="bg-white rounded-2xl border border-slate-200/90 shadow-2xs overflow-hidden transition-all">
          <button
            type="button"
            onClick={() => toggleSection('family')}
            className="w-full min-h-[56px] px-4 py-3.5 flex items-center justify-between text-left cursor-pointer hover:bg-slate-50/80 transition-colors"
          >
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-10 h-10 rounded-xl bg-teal-50 border border-teal-200 text-teal-800 flex items-center justify-center shrink-0">
                <Users className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <h2 className="text-xs sm:text-sm font-extrabold text-slate-900 truncate">
                    Family Member Profiles
                  </h2>
                  <span className="px-2 py-0.5 rounded-md text-[10px] font-bold font-mono-num bg-teal-50 text-teal-800 border border-teal-200 whitespace-nowrap shrink-0">
                    {familyMembers.length} Saved
                  </span>
                </div>
                <p className="text-[11px] text-slate-500 font-medium truncate">
                  Saved parent, spouse &amp; dependent details for 1-tap booking
                </p>
              </div>
            </div>

            <div className="w-8 h-8 rounded-lg bg-slate-100 flex items-center justify-center text-slate-500 shrink-0">
              {openSections.family ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
            </div>
          </button>

          {openSections.family && (
            <div className="px-4 pb-4 pt-2 border-t border-slate-100 space-y-3 animate-in fade-in duration-150">
              <div className="flex items-center justify-between gap-2 pt-1">
                <p className="text-xs text-slate-600 font-medium">
                  Save family profiles to auto-fill bookings and link prescriptions:
                </p>
                <button
                  type="button"
                  onClick={() => openFamilyMemberModal()}
                  className="min-h-[40px] px-3.5 py-2 bg-[#084d3e] hover:bg-[#063f33] text-white text-xs font-bold rounded-xl flex items-center gap-1.5 transition-all cursor-pointer shadow-2xs active:scale-[0.97] shrink-0"
                >
                  <Plus className="w-3.5 h-3.5 stroke-[2.5]" />
                  <span>Add Member</span>
                </button>
              </div>

              {familyMembers.length === 0 ? (
                <div className="p-4 rounded-xl border border-dashed border-slate-200 bg-slate-50 text-center text-xs text-slate-500">
                  No family member profiles saved yet. Tap <strong>Add Member</strong> to add Father, Mother, Spouse, or Child.
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {familyMembers.map((member) => {
                    const memberAge = getDisplayAge(member.dateOfBirth, member.age, 0);
                    return (
                      <div
                        key={member.id}
                        className="p-3.5 rounded-xl border border-slate-200 bg-slate-50/70 space-y-2.5"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <h4 className="text-xs font-extrabold text-slate-900 truncate">{member.name}</h4>
                              <span className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-teal-100 text-teal-900 border border-teal-200">
                                {member.relationship}
                              </span>
                            </div>
                            <p className="text-[11px] text-slate-600 mt-1 font-mono-num">
                              {memberAge > 0 ? `${memberAge} Yrs` : 'Age not set'}
                              {member.gender ? ` • ${member.gender}` : ''}
                              {member.bloodGroup ? ` • ${member.bloodGroup}` : ''}
                            </p>
                          </div>

                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              onClick={() => openFamilyMemberModal(member)}
                              aria-label={`Edit ${member.name}`}
                              className="w-8 h-8 rounded-lg border border-slate-200 bg-white hover:bg-emerald-50 text-slate-600 hover:text-emerald-800 flex items-center justify-center cursor-pointer"
                            >
                              <Edit3 className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              disabled={deletingMemberId === member.id}
                              onClick={() => handleDeleteFamilyMember(member)}
                              aria-label={`Remove ${member.name}`}
                              className="w-8 h-8 rounded-lg border border-rose-200 bg-white hover:bg-rose-50 text-rose-600 flex items-center justify-center cursor-pointer disabled:opacity-60"
                            >
                              {deletingMemberId === member.id ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <Trash2 className="w-3.5 h-3.5" />
                              )}
                            </button>
                          </div>
                        </div>

                        {(member.allergies || member.medicalHistory) && (
                          <div className="pt-2 border-t border-slate-200/70 space-y-1 text-[11px]">
                            {member.allergies && (
                              <p className="text-rose-800 truncate">
                                <span className="font-bold">Allergies:</span> {member.allergies}
                              </p>
                            )}
                            {member.medicalHistory && (
                              <p className="text-slate-600 line-clamp-2">
                                <span className="font-bold text-slate-700">History:</span> {member.medicalHistory}
                              </p>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>

        {/* ACCORDION 4: ALLERGIES */}
        <div className="bg-white rounded-2xl border border-slate-200/90 shadow-2xs overflow-hidden transition-all">
          <button
            type="button"
            onClick={() => toggleSection('allergies')}
            className="w-full min-h-[56px] px-4 py-3.5 flex items-center justify-between text-left cursor-pointer hover:bg-slate-50/80 transition-colors"
          >
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-10 h-10 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 flex items-center justify-center shrink-0">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <h2 className="text-xs sm:text-sm font-extrabold text-slate-900 truncate">Allergies</h2>
                  {patientUser.allergies && (
                    <span className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-rose-50 text-rose-800 border border-rose-200 whitespace-nowrap shrink-0">
                      Recorded
                    </span>
                  )}
                </div>
                <p className="text-[11px] text-slate-500 font-medium truncate">
                  Drug, antibiotic, latex &amp; clinical sensitivities
                </p>
              </div>
            </div>

            <div className="w-8 h-8 rounded-lg bg-slate-100 flex items-center justify-center text-slate-500 shrink-0">
              {openSections.allergies ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
            </div>
          </button>

          {openSections.allergies && (
            <div className="px-4 pb-4 pt-2 border-t border-slate-100 space-y-3 animate-in fade-in duration-150">
              {isEditingAllergies ? (
                <form onSubmit={handleSaveInlineAllergies} className="space-y-2.5 pt-1">
                  <label className="block text-[11px] font-bold text-slate-600 uppercase tracking-wider">
                    Known Drug &amp; Material Allergies (comma separated)
                  </label>
                  <textarea
                    rows={2}
                    value={inlineAllergies}
                    onChange={(e) => setInlineAllergies(e.target.value)}
                    placeholder="e.g. Penicillin, Sulfa drugs, Latex"
                    className="w-full p-3 bg-slate-50 border border-slate-300 rounded-xl text-xs text-slate-900 font-medium focus:bg-white focus:outline-hidden focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600"
                  />
                  <div className="flex items-center justify-end gap-2">
                    <button
                      type="button"
                      disabled={isSavingAllergies}
                      onClick={() => {
                        setInlineAllergies(patientUser.allergies || '');
                        setIsEditingAllergies(false);
                      }}
                      className="min-h-[38px] px-3.5 py-1.5 rounded-xl border border-slate-200 text-xs font-bold text-slate-600 hover:bg-slate-100 cursor-pointer"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={isSavingAllergies}
                      className="min-h-[38px] px-4 py-1.5 rounded-xl bg-[#084d3e] hover:bg-[#063f33] text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                    >
                      {isSavingAllergies && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                      <span>Save Allergies</span>
                    </button>
                  </div>
                </form>
              ) : (
                <div className="p-3.5 rounded-xl bg-rose-50/50 border border-rose-200/80 flex items-start justify-between gap-3 mt-1">
                  <p className="text-xs font-semibold text-rose-950 leading-relaxed">
                    {patientUser.allergies ? patientUser.allergies : 'No known drug allergies recorded.'}
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      setInlineAllergies(patientUser.allergies || '');
                      setIsEditingAllergies(true);
                    }}
                    className="min-h-[34px] px-3 py-1 rounded-lg border border-rose-200 bg-white hover:bg-rose-50 text-rose-800 text-[11px] font-bold shrink-0 cursor-pointer"
                  >
                    {patientUser.allergies ? 'Edit' : 'Add'}
                  </button>
                </div>
              )}
            </div>
          )}
        </div>

        {/* ACCORDION 5: MEDICAL HISTORY (PATIENT EDITABLE + STRICTLY READ-ONLY CLINICIAN VISIT NOTES) */}
        <div className="bg-white rounded-2xl border border-slate-200/90 shadow-2xs overflow-hidden transition-all">
          <button
            type="button"
            onClick={() => toggleSection('medicalHistory')}
            className="w-full min-h-[56px] px-4 py-3.5 flex items-center justify-between text-left cursor-pointer hover:bg-slate-50/80 transition-colors"
          >
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-10 h-10 rounded-xl bg-sky-50 border border-sky-200 text-sky-700 flex items-center justify-center shrink-0">
                <HeartPulse className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <h2 className="text-xs sm:text-sm font-extrabold text-slate-900 truncate">
                    Medical History
                  </h2>
                  {visitNotes.length > 0 && (
                    <span className="px-2 py-0.5 rounded-md text-[10px] font-bold font-mono-num bg-sky-50 text-sky-800 border border-sky-200 whitespace-nowrap shrink-0">
                      {visitNotes.length} Visit {visitNotes.length === 1 ? 'Note' : 'Notes'}
                    </span>
                  )}
                </div>
                <p className="text-[11px] text-slate-500 font-medium truncate">
                  Conditions, health insurance &amp; read-only clinician visit notes
                </p>
              </div>
            </div>

            <div className="w-8 h-8 rounded-lg bg-slate-100 flex items-center justify-center text-slate-500 shrink-0">
              {openSections.medicalHistory ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
            </div>
          </button>

          {openSections.medicalHistory && (
            <div className="px-4 pb-4 pt-2 border-t border-slate-100 space-y-4 animate-in fade-in duration-150">
              {/* Patient-Editable Medical History & Insurance */}
              <div className="bg-slate-50 rounded-2xl border border-slate-200 p-3.5 space-y-3 mt-1">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h4 className="text-xs font-bold text-slate-900">Your Medical Notes &amp; Insurance</h4>
                    <p className="text-[10.5px] text-slate-500">Chronic conditions, surgeries &amp; policy details</p>
                  </div>
                  {!isEditingMedHistory && (
                    <button
                      type="button"
                      onClick={() => {
                        setInlineMedHistory(patientUser.medicalHistory || '');
                        setInlineInsProvider(patientUser.insuranceProvider || '');
                        setInlineInsPolicy(patientUser.insurancePolicyNumber || '');
                        setIsEditingMedHistory(true);
                      }}
                      className="min-h-[34px] px-3 py-1 rounded-lg border border-slate-200 bg-white hover:bg-emerald-50 text-slate-700 hover:text-emerald-800 text-[11px] font-bold cursor-pointer inline-flex items-center gap-1"
                    >
                      <Edit3 className="w-3 h-3" />
                      <span>{patientUser.medicalHistory ? 'Edit' : 'Add'}</span>
                    </button>
                  )}
                </div>

                {isEditingMedHistory ? (
                  <form onSubmit={handleSaveInlineMedHistory} className="space-y-3">
                    <div>
                      <label className="block text-[10px] font-bold text-slate-500 uppercase tracking-wider mb-1">
                        Chronic Conditions &amp; Medical History
                      </label>
                      <textarea
                        rows={3}
                        value={inlineMedHistory}
                        onChange={(e) => setInlineMedHistory(e.target.value)}
                        placeholder="e.g. Hypertension, Type 2 Diabetes, Past surgeries"
                        className="w-full p-3 bg-white border border-slate-300 rounded-xl text-xs text-slate-900 font-medium focus:outline-hidden focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600"
                      />
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <div>
                        <label className="block text-[10px] font-bold text-slate-500 uppercase tracking-wider mb-1">
                          Insurance Provider
                        </label>
                        <input
                          type="text"
                          value={inlineInsProvider}
                          onChange={(e) => setInlineInsProvider(e.target.value)}
                          placeholder="e.g. Star Health, HDFC Ergo"
                          className="w-full min-h-[40px] px-3 bg-white border border-slate-300 rounded-xl text-xs text-slate-900 font-medium focus:outline-hidden focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600"
                        />
                      </div>
                      <div>
                        <label className="block text-[10px] font-bold text-slate-500 uppercase tracking-wider mb-1">
                          Policy Number
                        </label>
                        <input
                          type="text"
                          value={inlineInsPolicy}
                          onChange={(e) => setInlineInsPolicy(e.target.value)}
                          placeholder="Policy ID"
                          className="w-full min-h-[40px] px-3 bg-white border border-slate-300 rounded-xl text-xs text-slate-900 font-mono-num font-medium focus:outline-hidden focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600"
                        />
                      </div>
                    </div>
                    <div className="flex items-center justify-end gap-2">
                      <button
                        type="button"
                        disabled={isSavingMedHistory}
                        onClick={() => setIsEditingMedHistory(false)}
                        className="min-h-[38px] px-3.5 py-1.5 rounded-xl border border-slate-200 bg-white text-xs font-bold text-slate-600 hover:bg-slate-100 cursor-pointer"
                      >
                        Cancel
                      </button>
                      <button
                        type="submit"
                        disabled={isSavingMedHistory}
                        className="min-h-[38px] px-4 py-1.5 rounded-xl bg-[#084d3e] hover:bg-[#063f33] text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                      >
                        {isSavingMedHistory && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                        <span>Save History</span>
                      </button>
                    </div>
                  </form>
                ) : (
                  <div className="space-y-2.5">
                    <div className="bg-white p-3 rounded-xl border border-slate-200/80 text-xs text-slate-800 leading-relaxed">
                      {patientUser.medicalHistory || 'No medical history recorded yet.'}
                    </div>
                    <div className="grid grid-cols-2 gap-2.5 text-xs">
                      <div className="bg-white p-2.5 rounded-xl border border-slate-200/80">
                        <span className="text-[10px] font-bold text-slate-400 uppercase block">Insurance Provider</span>
                        <p className="font-bold text-slate-800 truncate mt-0.5">
                          {patientUser.insuranceProvider || 'Not provided'}
                        </p>
                      </div>
                      <div className="bg-white p-2.5 rounded-xl border border-slate-200/80">
                        <span className="text-[10px] font-bold text-slate-400 uppercase block">Policy Number</span>
                        <p className="font-bold text-slate-800 font-mono-num truncate mt-0.5">
                          {patientUser.insurancePolicyNumber || 'Not provided'}
                        </p>
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {/* Strictly Read-Only Clinician Visit Medical Notes */}
              <div className="bg-sky-50/50 rounded-2xl border border-sky-200/90 p-3.5 space-y-2.5">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-2">
                    <Stethoscope className="w-4 h-4 text-sky-700 shrink-0" />
                    <h4 className="text-xs font-bold text-slate-900">Doctor &amp; Clinician Visit Notes</h4>
                  </div>
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-bold bg-sky-100 text-sky-900 border border-sky-200">
                    <Lock className="w-3 h-3" />
                    <span>Read-Only</span>
                  </span>
                </div>

                {visitNotes.length === 0 ? (
                  <p className="bg-white rounded-xl border border-sky-100 p-3 text-xs text-slate-500 text-center">
                    No clinician visit notes recorded yet. Notes logged by your doctor or nurse during home visits appear here automatically.
                  </p>
                ) : (
                  <div className="space-y-2">
                    {visitNotes.map((entry, idx) => (
                      <div
                        key={`${entry.bookingId}-${idx}`}
                        className="bg-white rounded-xl border border-sky-200/80 p-3 space-y-1.5"
                      >
                        <div className="flex items-center justify-between gap-2 flex-wrap">
                          <span className="text-xs font-bold text-slate-900">
                            {entry.serviceName || 'Home Visit Consultation'}
                          </span>
                          <span className="text-[10px] font-mono-num text-sky-800 bg-sky-50 border border-sky-200 px-1.5 py-0.5 rounded">
                            Visit #{entry.bookingId}
                          </span>
                        </div>
                        <p className="text-xs text-slate-700 leading-relaxed whitespace-pre-line">
                          {entry.note}
                        </p>
                        <div className="flex items-center justify-between gap-2 text-[10px] text-slate-400 pt-1 border-t border-slate-100">
                          <span>By {entry.providerName || 'Attending Clinician'}</span>
                          {entry.recordedAt && (
                            <span className="font-mono-num">
                              {new Date(entry.recordedAt).toLocaleDateString()}
                            </span>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        {/* ACCORDION 6: PRESCRIPTION UPLOAD (MULTI-PRESCRIPTION + SELF / FAMILY MEMBER) */}
        <div className="bg-white rounded-2xl border border-slate-200/90 shadow-2xs overflow-hidden transition-all">
          <button
            type="button"
            onClick={() => toggleSection('prescriptions')}
            className="w-full min-h-[56px] px-4 py-3.5 flex items-center justify-between text-left cursor-pointer hover:bg-slate-50/80 transition-colors"
          >
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-10 h-10 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-700 flex items-center justify-center shrink-0">
                <FileText className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <h2 className="text-xs sm:text-sm font-extrabold text-slate-900 truncate">
                    Prescription Upload
                  </h2>
                  <span className="px-2 py-0.5 rounded-md text-[10px] font-bold font-mono-num bg-emerald-50 text-emerald-800 border border-emerald-200 whitespace-nowrap shrink-0">
                    {prescriptions.length} Uploaded
                  </span>
                </div>
                <p className="text-[11px] text-slate-500 font-medium truncate">
                  Upload multiple prescriptions for Self or Family Members (JPG, PNG, PDF)
                </p>
              </div>
            </div>

            <div className="w-8 h-8 rounded-lg bg-slate-100 flex items-center justify-center text-slate-500 shrink-0">
              {openSections.prescriptions ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
            </div>
          </button>

          {openSections.prescriptions && (
            <div className="px-4 pb-4 pt-2 border-t border-slate-100 space-y-3 animate-in fade-in duration-150">
              <div className="flex items-center justify-between gap-2 pt-1">
                <p className="text-xs text-slate-600 font-medium">
                  Clinical orders, uploaded Rx images, and diagnostic slips:
                </p>
                <button
                  type="button"
                  onClick={() => {
                    resetUploadModal();
                    setIsUploadDocOpen(true);
                  }}
                  className="min-h-[40px] px-3.5 py-1.5 bg-[#084d3e] hover:bg-[#063b30] text-white font-bold rounded-xl text-xs flex items-center gap-1.5 shadow-2xs shrink-0 cursor-pointer active:scale-[0.97]"
                >
                  <Upload className="w-3.5 h-3.5" />
                  <span>Upload Prescription</span>
                </button>
              </div>

              <div className="divide-y divide-slate-200/80 bg-white rounded-xl border border-slate-200/80 px-3">
                {isLoadingMedicalRecords && prescriptions.length === 0 ? (
                  <div className="py-5 flex items-center justify-center gap-2 text-xs text-slate-500">
                    <Loader2 className="w-4 h-4 animate-spin text-emerald-700" />
                    <span>Loading prescriptions from medical chart...</span>
                  </div>
                ) : prescriptions.length > 0 ? (
                  prescriptions.map((rx) => {
                    const rxTitle = rx.name || rx.medicationName || 'Medical Prescription';
                    const rxMeta = [rx.dosage, rx.frequency].filter(Boolean).join(' • ');
                    const memberBadge =
                      rx.isSelf === false && rx.patientName
                        ? `${rx.patientName}${rx.relationship ? ` (${rx.relationship})` : ''}`
                        : 'Self';

                    return (
                      <div key={rx.id} className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                        <div className="flex items-start gap-2.5 min-w-0">
                          <div className="w-8 h-8 rounded-lg bg-teal-50 border border-teal-200 flex items-center justify-center text-teal-700 shrink-0 mt-0.5">
                            <FileCheck className="w-4 h-4" />
                          </div>
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <h5 className="text-xs font-bold text-slate-900 truncate">{rxTitle}</h5>
                              <span
                                className={`px-1.5 py-0.5 rounded text-[10px] font-bold border ${
                                  rx.isSelf === false
                                    ? 'bg-sky-50 text-sky-800 border-sky-200'
                                    : 'bg-emerald-50 text-emerald-800 border-emerald-200'
                                }`}
                              >
                                {memberBadge}
                              </span>
                            </div>
                            <p className="text-[10.5px] text-slate-500 truncate mt-0.5">
                              {rx.doctor || 'Attending Physician'} • {rx.date || 'Uploaded'}
                              {rx.fileName ? ` • ${rx.fileName}` : ''}
                            </p>
                            {(rxMeta || rx.instructions) && (
                              <p className="text-[10.5px] text-slate-600 truncate mt-0.5">
                                {rxMeta}
                                {rxMeta && rx.instructions ? ' — ' : ''}
                                {rx.instructions || ''}
                              </p>
                            )}
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0 self-end sm:self-center">
                          {rx.fileUrl && (
                            <>
                              <a
                                href={rx.fileUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="min-h-[34px] px-2.5 py-1 border border-teal-200 bg-teal-50/70 hover:bg-teal-100 rounded-lg text-[11px] font-semibold text-teal-800 inline-flex items-center gap-1 cursor-pointer"
                              >
                                <Eye className="w-3.5 h-3.5 text-teal-700" />
                                <span>View</span>
                              </a>
                              <a
                                href={rx.fileUrl}
                                download={rx.fileName || `${rxTitle}.pdf`}
                                className="min-h-[34px] px-2.5 py-1 border border-slate-200 bg-white hover:bg-slate-50 rounded-lg text-[11px] font-semibold text-slate-700 inline-flex items-center gap-1 cursor-pointer"
                              >
                                <Download className="w-3.5 h-3.5 text-teal-600" />
                                <span>Download</span>
                              </a>
                            </>
                          )}
                          <button
                            type="button"
                            disabled={deletingRxId === rx.id}
                            onClick={() => handleDeletePrescription(rx.id)}
                            aria-label={`Delete ${rxTitle}`}
                            className="min-h-[34px] px-2.5 py-1 border border-rose-200 bg-white hover:bg-rose-50 rounded-lg text-[11px] font-semibold text-rose-700 inline-flex items-center gap-1 cursor-pointer disabled:opacity-60"
                          >
                            {deletingRxId === rx.id ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <Trash2 className="w-3.5 h-3.5" />
                            )}
                            <span>Delete</span>
                          </button>
                        </div>
                      </div>
                    );
                  })
                ) : (
                  <p className="text-xs text-slate-400 py-4 text-center">
                    No prescriptions uploaded yet.
                  </p>
                )}
              </div>
            </div>
          )}
        </div>

        {/* ACCORDION 7: VITALS HISTORY & TREND */}
        <div className="bg-white rounded-2xl border border-slate-200/90 shadow-2xs overflow-hidden transition-all">
          <button
            type="button"
            onClick={() => toggleSection('vitals')}
            className="w-full min-h-[56px] px-4 py-3.5 flex items-center justify-between text-left cursor-pointer hover:bg-slate-50/80 transition-colors"
          >
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-10 h-10 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-700 flex items-center justify-center shrink-0">
                <Activity className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <h2 className="text-xs sm:text-sm font-extrabold text-slate-900 truncate">
                    Vitals History &amp; Trend
                  </h2>
                  {patientVitals.length > 0 && (
                    <span className="px-2 py-0.5 rounded-md text-[10px] font-bold font-mono-num bg-emerald-50 text-emerald-800 border border-emerald-200 whitespace-nowrap shrink-0">
                      {patientVitals.length} Readings
                    </span>
                  )}
                </div>
                <p className="text-[11px] text-slate-500 font-medium truncate">
                  Clinical bedside vitals logged across your home visits
                </p>
              </div>
            </div>

            <div className="w-8 h-8 rounded-lg bg-slate-100 flex items-center justify-center text-slate-500 shrink-0">
              {openSections.vitals ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
            </div>
          </button>

          {openSections.vitals && (
            <div className="px-4 pb-4 pt-2 border-t border-slate-100 space-y-3 animate-in fade-in duration-150">
              <div className="flex items-center justify-between gap-2 pt-1">
                <p className="text-xs text-slate-600 font-medium">
                  Recorded blood pressure, heart rate, SpO₂ &amp; temperature readings:
                </p>
                <button
                  type="button"
                  onClick={() => refreshPatientMedicalRecords()}
                  disabled={isLoadingMedicalRecords}
                  className="min-h-[36px] px-2.5 py-1.5 bg-slate-50 hover:bg-slate-100 border border-slate-200 text-slate-700 font-semibold rounded-xl text-[11px] flex items-center gap-1.5 shrink-0 cursor-pointer disabled:opacity-60"
                  title="Refresh Vitals & Medical Records"
                >
                  <RefreshCw className={`w-3.5 h-3.5 text-emerald-700 ${isLoadingMedicalRecords ? 'animate-spin' : ''}`} />
                  <span>Refresh</span>
                </button>
              </div>

              {isLoadingMedicalRecords && patientVitals.length === 0 ? (
                <div className="bg-slate-50 rounded-xl border border-slate-200/80 py-6 flex items-center justify-center gap-2 text-xs text-slate-500">
                  <Loader2 className="w-4 h-4 animate-spin text-emerald-700" />
                  <span>Loading vitals history...</span>
                </div>
              ) : patientVitals.length === 0 ? (
                <div className="bg-slate-50 rounded-xl border border-slate-200/80 px-4 py-5 text-center space-y-1">
                  <p className="text-xs font-semibold text-slate-600">No vitals recorded yet</p>
                  <p className="text-[11px] text-slate-400">
                    Vitals captured by your nurse or clinician during active home visits appear here automatically.
                  </p>
                </div>
              ) : (
                (() => {
                  const latest = patientVitals[0];
                  const chronological = [...patientVitals].reverse();
                  const chartW = 360;
                  const chartH = 128;
                  const padX = 16;
                  const padY = 14;
                  const usableW = chartW - padX * 2;
                  const usableH = chartH - padY * 2;
                  const minVal = 40;
                  const maxVal = 190;

                  const mapPoints = (extractor: (v: typeof chronological[number]) => number | null | undefined) => {
                    const pts: { x: number; y: number; val: number; idx: number }[] = [];
                    const count = chronological.length;
                    chronological.forEach((v, idx) => {
                      const raw = extractor(v);
                      if (typeof raw === 'number' && Number.isFinite(raw)) {
                        const x = count === 1 ? chartW / 2 : padX + (idx / (count - 1)) * usableW;
                        const clamped = Math.max(minVal, Math.min(maxVal, raw));
                        const y = padY + (1 - (clamped - minVal) / (maxVal - minVal)) * usableH;
                        pts.push({ x, y, val: raw, idx });
                      }
                    });
                    return pts;
                  };

                  const sysPts = mapPoints((v) => v.bloodPressureSys);
                  const diaPts = mapPoints((v) => v.bloodPressureDia);
                  const hrPts = mapPoints((v) => v.heartRate);
                  const spo2Pts = mapPoints((v) => v.spO2);
                  const hasChartPoints =
                    sysPts.length > 0 || diaPts.length > 0 || hrPts.length > 0 || spo2Pts.length > 0;

                  const formatRecorded = (iso?: string | null) => {
                    if (!iso) return 'Recent';
                    const d = new Date(iso);
                    if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
                    return d.toLocaleString(undefined, {
                      month: 'short',
                      day: 'numeric',
                      hour: '2-digit',
                      minute: '2-digit',
                    });
                  };

                  return (
                    <div className="space-y-3">
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                        <div className="bg-slate-50 rounded-xl border border-slate-200/80 p-2.5">
                          <span className="text-[10px] font-bold text-slate-400 uppercase block">Blood Pressure</span>
                          <span className="text-xs sm:text-sm font-extrabold text-emerald-900 font-mono-num">
                            {latest.bloodPressure || (latest.bloodPressureSys ? `${latest.bloodPressureSys}` : '—')}
                          </span>
                          <span className="text-[10px] text-slate-400 ml-1">mmHg</span>
                        </div>
                        <div className="bg-slate-50 rounded-xl border border-slate-200/80 p-2.5">
                          <span className="text-[10px] font-bold text-slate-400 uppercase block">Pulse Rate</span>
                          <span className="text-xs sm:text-sm font-extrabold text-rose-700 font-mono-num">
                            {latest.heartRate ?? '—'}
                          </span>
                          <span className="text-[10px] text-slate-400 ml-1">bpm</span>
                        </div>
                        <div className="bg-slate-50 rounded-xl border border-slate-200/80 p-2.5">
                          <span className="text-[10px] font-bold text-slate-400 uppercase block">SpO₂</span>
                          <span className="text-xs sm:text-sm font-extrabold text-sky-700 font-mono-num">
                            {latest.spO2 != null ? `${latest.spO2}%` : '—'}
                          </span>
                        </div>
                        <div className="bg-slate-50 rounded-xl border border-slate-200/80 p-2.5">
                          <span className="text-[10px] font-bold text-slate-400 uppercase block">Temperature</span>
                          <span className="text-xs sm:text-sm font-extrabold text-amber-700 font-mono-num">
                            {latest.temperatureF != null
                              ? `${latest.temperatureF}°F`
                              : latest.temperatureC != null
                              ? `${latest.temperatureC}°C`
                              : '—'}
                          </span>
                        </div>
                      </div>

                      {hasChartPoints && (
                        <div className="bg-slate-50 rounded-xl border border-slate-200/80 p-3 space-y-2">
                          <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] font-semibold text-slate-600">
                            <span className="text-slate-800 font-bold uppercase tracking-wider">
                              Trend ({chronological.length} {chronological.length === 1 ? 'Reading' : 'Readings'})
                            </span>
                            <div className="flex flex-wrap items-center gap-3">
                              {sysPts.length > 0 && (
                                <span className="inline-flex items-center gap-1">
                                  <span className="w-2 h-2 rounded-full bg-emerald-600" />
                                  Sys BP
                                </span>
                              )}
                              {diaPts.length > 0 && (
                                <span className="inline-flex items-center gap-1">
                                  <span className="w-2 h-2 rounded-full bg-teal-500" />
                                  Dia BP
                                </span>
                              )}
                              {hrPts.length > 0 && (
                                <span className="inline-flex items-center gap-1">
                                  <span className="w-2 h-2 rounded-full bg-rose-600" />
                                  Pulse
                                </span>
                              )}
                              {spo2Pts.length > 0 && (
                                <span className="inline-flex items-center gap-1">
                                  <span className="w-2 h-2 rounded-full bg-sky-600" />
                                  SpO₂
                                </span>
                              )}
                            </div>
                          </div>

                          <svg
                            viewBox={`0 0 ${chartW} ${chartH}`}
                            className="w-full h-32 overflow-visible"
                            role="img"
                            aria-label="Patient vitals trend chart"
                          >
                            {[60, 90, 120, 150].map((refVal) => {
                              const y = padY + (1 - (refVal - minVal) / (maxVal - minVal)) * usableH;
                              return (
                                <g key={refVal}>
                                  <line
                                    x1={padX}
                                    x2={chartW - padX}
                                    y1={y}
                                    y2={y}
                                    stroke="#e2e8f0"
                                    strokeDasharray="3 3"
                                    strokeWidth="1"
                                  />
                                  <text x={2} y={y + 3} fontSize="8" fill="#94a3b8">
                                    {refVal}
                                  </text>
                                </g>
                              );
                            })}

                            {[
                              { pts: sysPts, color: '#059669' },
                              { pts: diaPts, color: '#14b8a6' },
                              { pts: hrPts, color: '#e11d48' },
                              { pts: spo2Pts, color: '#0284c7' },
                            ].map((series, sIdx) => (
                              <g key={sIdx}>
                                {series.pts.length > 1 && (
                                  <polyline
                                    fill="none"
                                    stroke={series.color}
                                    strokeWidth="2"
                                    strokeLinecap="round"
                                    strokeLinejoin="round"
                                    points={series.pts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ')}
                                  />
                                )}
                                {series.pts.map((p) => (
                                  <circle
                                    key={p.idx}
                                    cx={p.x}
                                    cy={p.y}
                                    r="3.2"
                                    fill={series.color}
                                    stroke="#ffffff"
                                    strokeWidth="1.2"
                                  />
                                ))}
                              </g>
                            ))}
                          </svg>

                          <div className="flex items-center justify-between text-[10px] text-slate-400 font-mono-num">
                            <span>{formatRecorded(chronological[0]?.recordedAt)}</span>
                            {chronological.length > 1 && (
                              <span>{formatRecorded(chronological[chronological.length - 1]?.recordedAt)}</span>
                            )}
                          </div>
                        </div>
                      )}

                      <div className="divide-y divide-slate-200/80 bg-white rounded-xl border border-slate-200/80 px-3">
                        {patientVitals.map((v) => {
                          const metrics = [
                            v.bloodPressure ? `BP ${v.bloodPressure}` : v.bloodPressureSys ? `BP ${v.bloodPressureSys}` : null,
                            v.heartRate != null ? `HR ${v.heartRate} bpm` : null,
                            v.spO2 != null ? `SpO₂ ${v.spO2}%` : null,
                            v.temperatureF != null
                              ? `Temp ${v.temperatureF}°F`
                              : v.temperatureC != null
                              ? `Temp ${v.temperatureC}°C`
                              : null,
                            v.glucoseMgDl != null ? `Glucose ${v.glucoseMgDl} mg/dL` : null,
                          ].filter(Boolean);

                          return (
                            <div key={v.id} className="py-2.5 space-y-1">
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-[11px] font-bold text-slate-800 font-mono-num">
                                  {formatRecorded(v.recordedAt)}
                                </span>
                                {v.bookingId && (
                                  <span className="text-[10px] font-mono-num text-emerald-700 bg-emerald-50 border border-emerald-200 px-1.5 py-0.5 rounded">
                                    Visit #{v.bookingId}
                                  </span>
                                )}
                              </div>
                              <p className="text-xs font-semibold text-slate-700 font-mono-num">
                                {metrics.length > 0 ? metrics.join(' • ') : 'Vitals recorded'}
                              </p>
                              {v.notes && (
                                <p className="text-[11px] text-slate-500 leading-snug">{v.notes}</p>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  );
                })()
              )}
            </div>
          )}
        </div>

        {/* SEND APP FEEDBACK SECTION */}
        <div className="mt-6 bg-white rounded-2xl border border-slate-200/80 p-4 shadow-2xs flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-teal-50 border border-teal-200 text-teal-800 flex items-center justify-center shrink-0">
              <MessageSquarePlus className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h3 className="text-xs sm:text-sm font-extrabold text-slate-900 truncate">Send App Feedback</h3>
              <p className="text-[11px] text-slate-500 truncate">
                Help us improve booking, navigation &amp; speed
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setIsAppFeedbackOpen(true)}
            className="min-h-[40px] px-3.5 py-2 rounded-xl bg-[#084d3e] hover:bg-[#063f33] text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer shrink-0 active:scale-[0.98]"
          >
            <span>Feedback</span>
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* SAFE LOG OUT BUTTON SECTION */}
        <div className="pt-6 pb-4 flex flex-col items-center border-t border-slate-200/80 mt-6">
          <button
            type="button"
            onClick={() => setIsLogoutConfirmOpen(true)}
            className="w-full max-w-sm min-h-[46px] py-2.5 px-4 rounded-xl border border-rose-300 hover:border-rose-400 bg-rose-50/80 hover:bg-rose-100 text-rose-700 font-bold text-xs transition-all flex items-center justify-center gap-2 cursor-pointer shadow-2xs active:scale-[0.98]"
          >
            <LogOut className="w-4 h-4 text-rose-600" />
            <span>Log Out of Map2Medic</span>
          </button>
          <p className="text-[11px] text-slate-400 mt-2 text-center">
            Signed in as <span className="font-medium text-slate-600">{patientUser.email || patientUser.phone}</span>
          </p>
        </div>
      </div>

      <AppFeedbackModal
        isOpen={isAppFeedbackOpen}
        onClose={() => setIsAppFeedbackOpen(false)}
        userId={patientUser.id || 'usr-patient-default'}
        userRole="patient"
      />

      {/* MODAL 1: EDIT PROFILE */}
      {isEditProfileOpen && (
        <div className="fixed inset-0 z-[70] flex items-end sm:items-center justify-center sm:p-4 bg-slate-900/65 backdrop-blur-xs animate-in fade-in duration-200">
          <div className="bg-white rounded-t-3xl sm:rounded-3xl shadow-2xl max-w-2xl w-full h-[94dvh] sm:h-auto sm:max-h-[90dvh] border border-slate-200 overflow-hidden flex flex-col">
            <form onSubmit={handleSaveProfile} className="flex-1 flex flex-col min-h-0">
              <div className="p-4 sm:px-6 bg-[#084d3e] text-white shrink-0 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <h3 className="text-xl sm:text-2xl font-extrabold font-heading truncate">Edit Patient Profile</h3>
                  <p className="text-xs sm:text-sm text-emerald-100 mt-0.5 truncate">
                    Update photo, personal details, address &amp; medical notes.
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="submit"
                    disabled={isSavingProfile}
                    className="min-h-[42px] px-4 py-2 rounded-xl bg-white hover:bg-emerald-50 text-[#084d3e] text-sm font-extrabold flex items-center gap-1.5 shadow-sm cursor-pointer disabled:opacity-60 active:scale-[0.97]"
                  >
                    {isSavingProfile ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <Check className="w-4 h-4 stroke-[2.75]" />
                    )}
                    <span>{isSavingProfile ? 'Saving...' : 'Save'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setIsEditProfileOpen(false)}
                    aria-label="Close edit profile"
                    className="min-w-[42px] min-h-[42px] flex items-center justify-center text-emerald-100 hover:text-white rounded-xl bg-white/10 hover:bg-white/20 cursor-pointer"
                  >
                    <X className="w-5 h-5" />
                  </button>
                </div>
              </div>

              <div className="flex-1 overflow-y-auto p-5 sm:p-6 space-y-6">
                {/* Photo Section */}
                <div className="flex flex-wrap items-center justify-between gap-4 p-4 rounded-2xl bg-slate-50 border border-slate-200/80">
                  <div className="flex items-center gap-4 min-w-0">
                    <div className="w-18 h-18 rounded-2xl overflow-hidden bg-white border-2 border-emerald-500/40 shrink-0 flex items-center justify-center shadow-2xs">
                      {editAvatar ? (
                        <img src={editAvatar} alt="Preview" className="w-full h-full object-cover" />
                      ) : (
                        <User className="w-8 h-8 text-slate-400" />
                      )}
                    </div>
                    <div className="space-y-1.5 min-w-0">
                      <p className="text-sm font-bold text-slate-900">Profile Photo</p>
                      <div className="flex flex-wrap items-center gap-2">
                        <label className="min-h-[44px] px-4 py-2 rounded-xl bg-white hover:bg-emerald-50 border border-slate-300 hover:border-emerald-400 text-sm font-bold text-slate-800 inline-flex items-center gap-2 cursor-pointer transition-colors">
                          <Camera className="w-4 h-4 text-emerald-700" />
                          <span>Change Photo</span>
                          <input type="file" accept="image/*" onChange={handlePatientAvatarChange} className="hidden" />
                        </label>
                        {editAvatar && (
                          <button
                            type="button"
                            onClick={() => setEditAvatar('')}
                            className="min-h-[44px] px-3 py-2 rounded-xl bg-rose-50 hover:bg-rose-100 border border-rose-200 text-sm font-bold text-rose-700 inline-flex items-center gap-1.5 cursor-pointer"
                          >
                            <Trash2 className="w-4 h-4" />
                            <span>Remove</span>
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                </div>

                {/* Section 1: Personal Details */}
                <div className="space-y-4">
                  <h4 className="text-xs font-extrabold text-teal-900 uppercase tracking-wider border-b border-slate-200 pb-2">
                    1. Personal Details
                  </h4>

                  <div>
                    <label className="block text-sm font-bold text-slate-800 mb-1.5">Full Name</label>
                    <input
                      type="text"
                      required
                      value={editName}
                      onChange={(e) => setEditName(e.target.value)}
                      placeholder="Enter your full name"
                      className="w-full min-h-[52px] bg-slate-50 border border-slate-300 rounded-2xl py-3 px-4 text-base text-slate-900 font-semibold focus:bg-white focus:outline-hidden focus:ring-2 focus:ring-emerald-600/25 focus:border-emerald-600"
                    />
                  </div>

                  <div>
                    <label className="block text-sm font-bold text-slate-800 mb-1.5">Date of Birth</label>
                    <input
                      type="date"
                      value={editDob}
                      onChange={(e) => setEditDob(e.target.value)}
                      className="w-full min-h-[52px] bg-slate-50 border border-slate-300 rounded-2xl py-3 px-4 text-base text-slate-900 font-semibold focus:bg-white focus:outline-hidden focus:ring-2 focus:ring-emerald-600/25 focus:border-emerald-600"
                    />
                  </div>

                  <div className="grid grid-cols-2 gap-3.5">
                    <div>
                      <label className="block text-sm font-bold text-slate-800 mb-1.5">Gender</label>
                      <select
                        value={editGender}
                        onChange={(e) => setEditGender(e.target.value)}
                        className="w-full min-h-[52px] bg-slate-50 border border-slate-300 rounded-2xl py-3 px-4 text-base text-slate-900 font-semibold focus:bg-white focus:outline-hidden focus:ring-2 focus:ring-emerald-600/25 focus:border-emerald-600"
                      >
                        <option value="">Select gender</option>
                        <option value="Male">Male</option>
                        <option value="Female">Female</option>
                        <option value="Other">Other</option>
                      </select>
                    </div>

                    <div>
                      <label className="block text-sm font-bold text-slate-800 mb-1.5">Blood Group</label>
                      <select
                        value={editBloodGroup}
                        onChange={(e) => setEditBloodGroup(e.target.value)}
                        className="w-full min-h-[52px] bg-slate-50 border border-slate-300 rounded-2xl py-3 px-4 text-base text-slate-900 font-semibold focus:bg-white focus:outline-hidden focus:ring-2 focus:ring-emerald-600/25 focus:border-emerald-600"
                      >
                        <option value="">Select blood group</option>
                        <option value="A+">A+</option>
                        <option value="A-">A-</option>
                        <option value="B+">B+</option>
                        <option value="B-">B-</option>
                        <option value="O+">O+</option>
                        <option value="O-">O-</option>
                        <option value="AB+">AB+</option>
                        <option value="AB-">AB-</option>
                      </select>
                    </div>
                  </div>
                </div>

                {/* Section 2: Contact & Home Address */}
                <div className="space-y-4">
                  <h4 className="text-xs font-extrabold text-teal-900 uppercase tracking-wider border-b border-slate-200 pb-2">
                    2. Contact &amp; Home Address
                  </h4>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-sm font-bold text-slate-800 mb-1.5">Phone Number</label>
                      <input
                        type="tel"
                        required
                        value={editPhone}
                        onChange={(e) => setEditPhone(e.target.value)}
                        placeholder="Enter phone number"
                        className="w-full min-h-[52px] bg-slate-50 border border-slate-300 rounded-2xl py-3 px-4 text-base text-slate-900 font-semibold font-mono-num focus:bg-white focus:outline-hidden focus:ring-2 focus:ring-emerald-600/25 focus:border-emerald-600"
                      />
                    </div>

                    <div>
                      <label className="block text-sm font-bold text-slate-800 mb-1.5">Email Address</label>
                      <input
                        type="email"
                        value={editEmail}
                        onChange={(e) => setEditEmail(e.target.value)}
                        placeholder="you@example.com"
                        className="w-full min-h-[52px] bg-slate-50 border border-slate-300 rounded-2xl py-3 px-4 text-base text-slate-900 font-semibold focus:bg-white focus:outline-hidden focus:ring-2 focus:ring-emerald-600/25 focus:border-emerald-600"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-sm font-bold text-slate-800 mb-1.5">Primary Delivery Address</label>
                    <textarea
                      rows={2}
                      value={editAddress}
                      onChange={(e) => setEditAddress(e.target.value)}
                      placeholder="Flat / House No., Building, Sector, City"
                      className="w-full min-h-[78px] bg-slate-50 border border-slate-300 rounded-2xl py-3 px-4 text-base text-slate-900 font-semibold leading-snug focus:bg-white focus:outline-hidden focus:ring-2 focus:ring-emerald-600/25 focus:border-emerald-600"
                    />
                  </div>
                </div>

                {/* Section 3: Emergency Contact */}
                <div className="space-y-4">
                  <h4 className="text-xs font-extrabold text-teal-900 uppercase tracking-wider border-b border-slate-200 pb-2">
                    3. Emergency Contact (Optional)
                  </h4>

                  <div>
                    <label className="block text-sm font-bold text-slate-800 mb-1.5">Emergency Contact Name</label>
                    <input
                      type="text"
                      value={editEmergencyName}
                      onChange={(e) => setEditEmergencyName(e.target.value)}
                      placeholder="Full name of emergency contact"
                      className="w-full min-h-[52px] bg-slate-50 border border-slate-300 rounded-2xl py-3 px-4 text-base text-slate-900 font-semibold focus:bg-white focus:outline-hidden focus:ring-2 focus:ring-emerald-600/25 focus:border-emerald-600"
                    />
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-sm font-bold text-slate-800 mb-1.5">Relationship</label>
                      <input
                        type="text"
                        value={editEmergencyRel}
                        onChange={(e) => setEditEmergencyRel(e.target.value)}
                        placeholder="e.g. Spouse, Parent, Sibling"
                        className="w-full min-h-[52px] bg-slate-50 border border-slate-300 rounded-2xl py-3 px-4 text-base text-slate-900 font-semibold focus:bg-white focus:outline-hidden focus:ring-2 focus:ring-emerald-600/25 focus:border-emerald-600"
                      />
                    </div>

                    <div>
                      <label className="block text-sm font-bold text-slate-800 mb-1.5">Emergency Phone</label>
                      <input
                        type="tel"
                        value={editEmergencyPhone}
                        onChange={(e) => setEditEmergencyPhone(e.target.value)}
                        placeholder="Enter emergency phone"
                        className="w-full min-h-[52px] bg-slate-50 border border-slate-300 rounded-2xl py-3 px-4 text-base text-slate-900 font-semibold font-mono-num focus:bg-white focus:outline-hidden focus:ring-2 focus:ring-emerald-600/25 focus:border-emerald-600"
                      />
                    </div>
                  </div>
                </div>

                {/* Section 4: Medical Notes & Insurance */}
                <div className="space-y-4">
                  <h4 className="text-xs font-extrabold text-teal-900 uppercase tracking-wider border-b border-slate-200 pb-2">
                    4. Medical History, Allergies &amp; Insurance
                  </h4>

                  <div>
                    <label className="block text-sm font-bold text-slate-800 mb-1.5">Known Drug Allergies</label>
                    <textarea
                      rows={2}
                      value={editAllergies}
                      onChange={(e) => setEditAllergies(e.target.value)}
                      placeholder="e.g. Penicillin, Sulfa drugs, Latex"
                      className="w-full min-h-[76px] bg-slate-50 border border-slate-300 rounded-2xl py-3 px-4 text-base text-slate-900 font-semibold leading-snug focus:bg-white focus:outline-hidden focus:ring-2 focus:ring-emerald-600/25 focus:border-emerald-600"
                    />
                  </div>

                  <div>
                    <label className="block text-sm font-bold text-slate-800 mb-1.5">
                      Medical History &amp; Chronic Conditions
                    </label>
                    <textarea
                      rows={3}
                      value={editMedicalHistory}
                      onChange={(e) => setEditMedicalHistory(e.target.value)}
                      placeholder="e.g. Hypertension, Diabetes Type II, Past surgeries"
                      className="w-full min-h-[96px] bg-slate-50 border border-slate-300 rounded-2xl py-3 px-4 text-base text-slate-900 font-semibold leading-snug focus:bg-white focus:outline-hidden focus:ring-2 focus:ring-emerald-600/25 focus:border-emerald-600"
                    />
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-sm font-bold text-slate-800 mb-1.5">Insurance Provider</label>
                      <input
                        type="text"
                        value={editInsuranceProvider}
                        onChange={(e) => setEditInsuranceProvider(e.target.value)}
                        placeholder="Optional insurer name"
                        className="w-full min-h-[52px] bg-slate-50 border border-slate-300 rounded-2xl py-3 px-4 text-base text-slate-900 font-semibold focus:bg-white focus:outline-hidden focus:ring-2 focus:ring-emerald-600/25 focus:border-emerald-600"
                      />
                    </div>
                    <div>
                      <label className="block text-sm font-bold text-slate-800 mb-1.5">Policy Number</label>
                      <input
                        type="text"
                        value={editInsurancePolicy}
                        onChange={(e) => setEditInsurancePolicy(e.target.value)}
                        placeholder="Optional policy number"
                        className="w-full min-h-[52px] bg-slate-50 border border-slate-300 rounded-2xl py-3 px-4 text-base text-slate-900 font-semibold font-mono-num focus:bg-white focus:outline-hidden focus:ring-2 focus:ring-emerald-600/25 focus:border-emerald-600"
                      />
                    </div>
                  </div>
                </div>
              </div>

              <div className="p-4 sm:px-6 bg-white border-t border-slate-200 grid grid-cols-2 gap-3 shrink-0 pb-safe shadow-[0_-4px_16px_rgba(15,23,42,0.06)]">
                <button
                  type="button"
                  disabled={isSavingProfile}
                  onClick={() => setIsEditProfileOpen(false)}
                  className="min-h-[50px] px-4 py-2.5 rounded-2xl border border-slate-300 text-base font-bold text-slate-700 hover:bg-slate-100 cursor-pointer disabled:opacity-60"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSavingProfile}
                  className="min-h-[50px] px-5 py-2.5 rounded-2xl bg-[#084d3e] hover:bg-[#063f33] text-white text-base font-bold shadow-sm cursor-pointer active:scale-[0.98] inline-flex items-center justify-center gap-2 disabled:opacity-60"
                >
                  {isSavingProfile ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Saving...</span>
                    </>
                  ) : (
                    <>
                      <Check className="w-4 h-4 stroke-[2.75]" />
                      <span>Save Changes</span>
                    </>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL 2: ADD / EDIT FAMILY MEMBER */}
      {isFamilyModalOpen && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs animate-in fade-in duration-150">
          <div className="bg-white rounded-3xl shadow-2xl max-w-md w-full border border-slate-200 overflow-hidden max-h-[90dvh] flex flex-col">
            <div className="p-4 px-5 bg-[#084d3e] text-white relative shrink-0">
              <button
                type="button"
                disabled={isSavingFamilyMember}
                onClick={() => setIsFamilyModalOpen(false)}
                className="absolute top-3.5 right-3.5 min-w-[36px] min-h-[36px] flex items-center justify-center text-emerald-200 hover:text-white rounded-xl hover:bg-white/10 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
              <h3 className="text-sm font-bold font-heading">
                {editingMember ? 'Edit Family Member Profile' : 'Add Family Member Profile'}
              </h3>
              <p className="text-[11px] text-emerald-100 mt-0.5">
                Auto-fill booking forms &amp; organize prescriptions by family member.
              </p>
            </div>

            <form onSubmit={handleSaveFamilyMember} className="p-4 sm:p-5 space-y-3 overflow-y-auto">
              <div>
                <label className="block text-[10px] font-bold text-slate-500 mb-1 uppercase tracking-wider">
                  Relationship *
                </label>
                <div className="flex flex-wrap gap-1.5">
                  {FAMILY_RELATIONSHIPS.map((rel) => (
                    <button
                      key={rel}
                      type="button"
                      onClick={() => setFamRelation(rel)}
                      className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition-all cursor-pointer ${
                        famRelation === rel
                          ? 'bg-[#084d3e] text-white border-[#084d3e]'
                          : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                      }`}
                    >
                      {rel}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label className="block text-[10px] font-bold text-slate-500 mb-1 uppercase tracking-wider">
                  Full Name *
                </label>
                <input
                  type="text"
                  required
                  value={famName}
                  onChange={(e) => setFamName(e.target.value)}
                  placeholder="Enter family member's full name"
                  className="w-full min-h-[44px] bg-slate-50 border border-slate-200 rounded-xl py-2 px-3 text-xs text-slate-900 font-medium focus:bg-white focus:outline-hidden focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600"
                />
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-[10px] font-bold text-slate-500 mb-1 uppercase tracking-wider">
                    Date of Birth
                  </label>
                  <input
                    type="date"
                    value={famDob}
                    onChange={(e) => setFamDob(e.target.value)}
                    className="w-full min-h-[44px] bg-slate-50 border border-slate-200 rounded-xl py-2 px-3 text-xs text-slate-900 font-medium focus:bg-white focus:outline-hidden focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600"
                  />
                </div>
                <div>
                  <label className="block text-[10px] font-bold text-slate-500 mb-1 uppercase tracking-wider">
                    Age (Years)
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={120}
                    value={famAge}
                    onChange={(e) => setFamAge(e.target.value)}
                    placeholder="e.g. 64"
                    className="w-full min-h-[44px] bg-slate-50 border border-slate-200 rounded-xl py-2 px-3 text-xs text-slate-900 font-medium focus:bg-white focus:outline-hidden focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-[10px] font-bold text-slate-500 mb-1 uppercase tracking-wider">
                    Gender
                  </label>
                  <select
                    value={famGender}
                    onChange={(e) => setFamGender(e.target.value)}
                    className="w-full min-h-[44px] bg-slate-50 border border-slate-200 rounded-xl py-2 px-3 text-xs text-slate-900 font-medium focus:bg-white focus:outline-hidden focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600"
                  >
                    <option value="">Select</option>
                    <option value="Female">Female</option>
                    <option value="Male">Male</option>
                    <option value="Other">Other</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[10px] font-bold text-slate-500 mb-1 uppercase tracking-wider">
                    Blood Group
                  </label>
                  <select
                    value={famBloodGroup}
                    onChange={(e) => setFamBloodGroup(e.target.value)}
                    className="w-full min-h-[44px] bg-slate-50 border border-slate-200 rounded-xl py-2 px-3 text-xs text-slate-900 font-medium focus:bg-white focus:outline-hidden focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600"
                  >
                    <option value="">Select</option>
                    <option value="A+">A+</option>
                    <option value="A-">A-</option>
                    <option value="B+">B+</option>
                    <option value="B-">B-</option>
                    <option value="O+">O+</option>
                    <option value="O-">O-</option>
                    <option value="AB+">AB+</option>
                    <option value="AB-">AB-</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-[10px] font-bold text-slate-500 mb-1 uppercase tracking-wider">
                  Allergies (Optional)
                </label>
                <input
                  type="text"
                  value={famAllergies}
                  onChange={(e) => setFamAllergies(e.target.value)}
                  placeholder="e.g. Penicillin, Aspirin"
                  className="w-full min-h-[44px] bg-slate-50 border border-slate-200 rounded-xl py-2 px-3 text-xs text-slate-900 font-medium focus:bg-white focus:outline-hidden focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600"
                />
              </div>

              <div>
                <label className="block text-[10px] font-bold text-slate-500 mb-1 uppercase tracking-wider">
                  Medical Notes (Optional)
                </label>
                <textarea
                  rows={2}
                  value={famMedicalHistory}
                  onChange={(e) => setFamMedicalHistory(e.target.value)}
                  placeholder="e.g. Cardiac pacemaker, Post-knee surgery"
                  className="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-900 font-medium focus:bg-white focus:outline-hidden focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600 resize-none"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  disabled={isSavingFamilyMember}
                  onClick={() => setIsFamilyModalOpen(false)}
                  className="min-h-[44px] px-4 py-2 rounded-xl border border-slate-200 text-xs font-bold text-slate-600 hover:bg-slate-100 cursor-pointer disabled:opacity-60"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSavingFamilyMember}
                  className="min-h-[44px] px-5 py-2 rounded-xl bg-[#084d3e] hover:bg-[#063f33] text-white text-xs font-bold shadow-sm cursor-pointer active:scale-[0.98] inline-flex items-center gap-1.5 disabled:opacity-60"
                >
                  {isSavingFamilyMember && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>{editingMember ? 'Save Changes' : 'Add Member'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL 3: UPLOAD PRESCRIPTION (SUPPORTS IMAGE/PDF + SELF OR FAMILY MEMBER) */}
      {isUploadDocOpen && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs animate-in fade-in duration-200">
          <div className="bg-white rounded-3xl shadow-2xl max-w-md w-full border border-slate-200 overflow-hidden max-h-[92dvh] flex flex-col">
            <div className="p-4 px-5 bg-[#084d3e] text-white relative shrink-0">
              <button
                type="button"
                disabled={isUploadingDoc}
                onClick={() => setIsUploadDocOpen(false)}
                className="absolute top-3.5 right-3.5 min-w-[36px] min-h-[36px] flex items-center justify-center text-emerald-200 hover:text-white rounded-xl hover:bg-white/10 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
              <h3 className="text-sm font-bold font-heading">Upload Prescription</h3>
              <p className="text-[11px] text-emerald-100 mt-0.5">
                Attach prescription images or PDFs for yourself or a family member.
              </p>
            </div>

            <form onSubmit={handleUploadDocumentSubmit} className="p-4 sm:p-5 space-y-3 overflow-y-auto">
              <div>
                <label className="block text-[10px] font-bold text-slate-500 mb-1 uppercase tracking-wider">
                  Prescription For *
                </label>
                <select
                  value={uploadTargetMemberId}
                  onChange={(e) => setUploadTargetMemberId(e.target.value)}
                  className="w-full min-h-[44px] bg-slate-50 border border-slate-200 rounded-xl py-2 px-3 text-xs text-slate-900 font-semibold focus:bg-white focus:outline-hidden focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600 cursor-pointer"
                >
                  <option value="">Myself ({patientUser.name || 'Account Holder'})</option>
                  {familyMembers.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name} ({m.relationship})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-[10px] font-bold text-slate-500 mb-1 uppercase tracking-wider">
                  Prescription File (JPG, PNG, WEBP, PDF)
                </label>
                <input
                  ref={rxFileInputRef}
                  type="file"
                  accept=".jpg,.jpeg,.png,.webp,.pdf,image/jpeg,image/png,image/webp,application/pdf"
                  onChange={(e) => {
                    const f = e.target.files?.[0] || null;
                    setSelectedRxFile(f);
                    if (f && !newDocName.trim()) {
                      setNewDocName(f.name.replace(/\.[^/.]+$/, ''));
                    }
                  }}
                  className="hidden"
                />
                <div
                  onClick={() => rxFileInputRef.current?.click()}
                  className="border-2 border-dashed border-emerald-300 rounded-2xl p-3.5 text-center bg-emerald-50/50 hover:bg-emerald-50 transition-colors cursor-pointer"
                >
                  <Upload className="w-5 h-5 text-emerald-700 mx-auto mb-1" />
                  {selectedRxFile ? (
                    <div className="space-y-0.5">
                      <p className="text-xs font-bold text-emerald-950 truncate px-2">{selectedRxFile.name}</p>
                      <p className="text-[10px] text-emerald-700">
                        {(selectedRxFile.size / 1024).toFixed(0)} KB • Tap to replace file
                      </p>
                    </div>
                  ) : (
                    <div>
                      <p className="text-xs font-bold text-slate-800">Tap to choose prescription file</p>
                      <p className="text-[10px] text-slate-500 mt-0.5">JPG, PNG, WEBP or PDF • Max 10 MB</p>
                    </div>
                  )}
                </div>
              </div>

              <div>
                <label className="block text-[10px] font-bold text-slate-500 mb-1 uppercase tracking-wider">
                  Document / Medication Title *
                </label>
                <input
                  type="text"
                  required
                  value={newDocName}
                  onChange={(e) => setNewDocName(e.target.value)}
                  placeholder="e.g. Cardiologist Prescription"
                  className="w-full min-h-[44px] bg-slate-50 border border-slate-200 rounded-xl py-2 px-3 text-xs text-slate-900 font-medium focus:bg-white focus:outline-hidden focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600"
                />
              </div>

              <div>
                <label className="block text-[10px] font-bold text-slate-500 mb-1 uppercase tracking-wider">
                  Ordering Physician / Hospital
                </label>
                <input
                  type="text"
                  value={newDocDoctor}
                  onChange={(e) => setNewDocDoctor(e.target.value)}
                  placeholder="Doctor or hospital name"
                  className="w-full min-h-[44px] bg-slate-50 border border-slate-200 rounded-xl py-2 px-3 text-xs text-slate-900 font-medium focus:bg-white focus:outline-hidden focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600"
                />
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-[10px] font-bold text-slate-500 mb-1 uppercase tracking-wider">
                    Dosage (Optional)
                  </label>
                  <input
                    type="text"
                    value={newDocDosage}
                    onChange={(e) => setNewDocDosage(e.target.value)}
                    placeholder="e.g. 500mg"
                    className="w-full min-h-[44px] bg-slate-50 border border-slate-200 rounded-xl py-2 px-3 text-xs text-slate-900 font-medium focus:bg-white focus:outline-hidden focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600"
                  />
                </div>
                <div>
                  <label className="block text-[10px] font-bold text-slate-500 mb-1 uppercase tracking-wider">
                    Frequency (Optional)
                  </label>
                  <input
                    type="text"
                    value={newDocFrequency}
                    onChange={(e) => setNewDocFrequency(e.target.value)}
                    placeholder="e.g. Twice daily"
                    className="w-full min-h-[44px] bg-slate-50 border border-slate-200 rounded-xl py-2 px-3 text-xs text-slate-900 font-medium focus:bg-white focus:outline-hidden focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600"
                  />
                </div>
              </div>

              <div>
                <label className="block text-[10px] font-bold text-slate-500 mb-1 uppercase tracking-wider">
                  Clinical Notes (Optional)
                </label>
                <input
                  type="text"
                  value={newDocNotes}
                  onChange={(e) => setNewDocNotes(e.target.value)}
                  placeholder="e.g. Take after meals for 7 days"
                  className="w-full min-h-[44px] bg-slate-50 border border-slate-200 rounded-xl py-2 px-3 text-xs text-slate-900 font-medium focus:bg-white focus:outline-hidden focus:ring-2 focus:ring-emerald-600/20 focus:border-emerald-600"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  disabled={isUploadingDoc}
                  onClick={() => setIsUploadDocOpen(false)}
                  className="min-h-[44px] px-4 py-2 rounded-xl border border-slate-200 text-xs font-bold text-slate-600 hover:bg-slate-100 cursor-pointer disabled:opacity-60"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isUploadingDoc}
                  className="min-h-[44px] px-5 py-2 rounded-xl bg-[#084d3e] hover:bg-[#063f33] text-white text-xs font-bold shadow-sm cursor-pointer active:scale-[0.98] inline-flex items-center gap-1.5 disabled:opacity-60"
                >
                  {isUploadingDoc && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>{isUploadingDoc ? 'Uploading...' : 'Upload & Save'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL 4: LOG OUT CONFIRMATION */}
      {isLogoutConfirmOpen && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs animate-in fade-in duration-150">
          <div className="bg-white rounded-3xl shadow-2xl max-w-sm w-full border border-slate-200 p-6 text-center space-y-4">
            <div className="w-12 h-12 rounded-2xl bg-rose-100 text-rose-600 flex items-center justify-center mx-auto">
              <LogOut className="w-6 h-6 text-rose-600" />
            </div>

            <div>
              <h3 className="text-base font-extrabold text-slate-900">Log Out Confirmation</h3>
              <p className="text-xs text-slate-500 mt-1">
                Are you sure you want to log out of your Map2Medic account? You will need to sign in again to book visits.
              </p>
            </div>

            <div className="grid grid-cols-2 gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setIsLogoutConfirmOpen(false)}
                className="min-h-[44px] py-2.5 rounded-xl border border-slate-200 text-xs font-bold text-slate-700 hover:bg-slate-100 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  setIsLogoutConfirmOpen(false);
                  logout();
                  showToast('Logged Out', 'You have been safely signed out.', 'info');
                }}
                className="min-h-[44px] py-2.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold shadow-md cursor-pointer"
              >
                Log Out
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
