import React, { useEffect, useState } from 'react';
import { UserCheck } from 'lucide-react';

interface RadarScannerProps {
  onMatchFound?: () => void;
  autoProgress?: boolean;
}

export const RadarScanner: React.FC<RadarScannerProps> = ({ onMatchFound, autoProgress = true }) => {
  const [activeCandidate, setActiveCandidate] = useState(0);
  const [matchProgress, setMatchProgress] = useState(25);

  const candidates = [
    { name: 'N1', role: 'Nurse RN', dist: '0.8 km', x: 28, y: 35, score: '96%' },
    { name: 'N2', role: 'Paramedic RN', dist: '1.4 km', x: 72, y: 38, score: '99%' },
    { name: 'N3', role: 'Physio Specialist', dist: '2.1 km', x: 50, y: 76, score: '94%' },
  ];

  useEffect(() => {
    const candidateTimer = setInterval(() => {
      setActiveCandidate((prev) => (prev + 1) % candidates.length);
    }, 1800);

    const progressTimer = setInterval(() => {
      setMatchProgress((prev) => {
        if (prev >= 100) {
          if (autoProgress && onMatchFound) {
            onMatchFound();
          }
          return 100;
        }
        return prev + 15;
      });
    }, 1200);

    return () => {
      clearInterval(candidateTimer);
      clearInterval(progressTimer);
    };
  }, [autoProgress, onMatchFound]);

  return (
    <div className="relative w-full flex flex-col items-center py-3">
      {/* Radar Dish Container */}
      <div className="relative w-48 h-48 flex items-center justify-center">
        {/* Radar concentric rings */}
        <div className="absolute inset-0 rounded-full border border-emerald-200/60 bg-radial from-emerald-100/30 via-emerald-50/20 to-transparent"></div>
        <div className="absolute inset-6 rounded-full border border-emerald-200/80"></div>
        <div className="absolute inset-12 rounded-full border border-emerald-300"></div>
        <div className="absolute inset-20 rounded-full border border-emerald-400/50"></div>

        {/* Crosshair lines */}
        <div className="absolute inset-x-0 top-1/2 h-[1px] bg-emerald-200/60"></div>
        <div className="absolute inset-y-0 left-1/2 w-[1px] bg-emerald-200/60"></div>

        {/* Sonar sweep needle */}
        <div
          className="absolute inset-0 rounded-full origin-center animate-spin pointer-events-none"
          style={{
            animationDuration: '3s',
            animationTimingFunction: 'linear',
            background: 'conic-gradient(from 0deg at 50% 50%, rgba(16, 185, 129, 0.35) 0deg, rgba(16, 185, 129, 0) 60deg, transparent 360deg)'
          }}
        ></div>

        {/* Center Target Indicator (Patient location) */}
        <div className="relative z-10 w-9 h-9 rounded-full bg-emerald-700 border-2 border-white shadow-md flex items-center justify-center text-white">
          <div className="w-2.5 h-2.5 rounded-full bg-emerald-300 animate-ping absolute"></div>
          <UserCheck className="w-4 h-4 text-white" />
        </div>

        {/* Candidate Specialist Nodes on the radar */}
        {candidates.map((cand, idx) => {
          const isSelected = idx === 1;
          const isActive = activeCandidate === idx;
          return (
            <div
              key={cand.role + idx}
              className={`absolute transition-all duration-500 transform -translate-x-1/2 -translate-y-1/2 ${
                isActive ? 'scale-110 z-20' : 'scale-95 z-10 opacity-80'
              }`}
              style={{ left: `${cand.x}%`, top: `${cand.y}%` }}
            >
              <div className="relative group">
                {isActive && (
                  <span className="absolute -inset-1 rounded-full bg-emerald-400 opacity-75 animate-ping"></span>
                )}
                <div
                  className={`w-7 h-7 rounded-full border-2 flex items-center justify-center text-[10px] font-bold shadow-sm ${
                    isSelected
                      ? 'bg-emerald-600 border-white text-white ring-2 ring-emerald-400'
                      : 'bg-white border-emerald-500 text-emerald-800'
                  }`}
                >
                  {cand.role.charAt(0)}
                </div>

                {/* Candidate badge */}
                <div className="absolute -bottom-4 left-1/2 transform -translate-x-1/2 bg-slate-900/90 text-white text-[8px] font-medium px-1.5 py-0.2 rounded-full whitespace-nowrap shadow-xs">
                  {cand.dist}
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* Matching status pill */}
      <div className="mt-2 flex items-center gap-2 bg-emerald-50 border border-emerald-200/80 rounded-full px-3 py-1 shadow-2xs">
        <span className="w-2 h-2 rounded-full bg-emerald-600 animate-pulse"></span>
        <span className="text-[11px] font-semibold text-emerald-800">
          {matchProgress < 50
            ? 'Scanning 6 certified specialists in DLF Phase 5...'
            : matchProgress < 85
            ? 'Matching skills: Injections, Phlebotomy & Physio...'
            : 'Nearest available nurse match verified (1.2 km)'}
        </span>
      </div>
    </div>
  );
};
