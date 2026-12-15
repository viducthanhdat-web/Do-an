import React, { createContext, useContext, useEffect, useRef, useState } from 'react';
import {
  onAuthStateChanged,
  User,
  signInWithPopup,
  GoogleAuthProvider,
  signOut,
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  getAdditionalUserInfo,
} from 'firebase/auth';
import {
  doc,
  getDoc,
  onSnapshot,
  serverTimestamp,
  updateDoc,
  writeBatch,
} from 'firebase/firestore';
import { auth, db } from './firebase';
import {
  BOOTSTRAP_ADMIN_EMAIL,
  isEduVnEmail,
  normalizeUserDoc,
  UserProfile,
} from '../types/schema';
import {
  reactivateExpiredSuspensionIfNeeded,
  releaseExpiredHoldsIfAny,
} from './exchangeService';

interface SignUpPayload {
  email: string;
  password: string;
  fullName: string;
  studentIdCode: string;
}

interface UpdateProfilePayload {
  full_name: string;
  student_id_code: string;
}

interface AuthContextType {
  user: User | null;
  profile: UserProfile | null;
  loading: boolean;
  signInWithGoogle: () => Promise<void>;
  signUpWithEmail: (payload: SignUpPayload) => Promise<void>;
  signInWithEmail: (email: string, pass: string) => Promise<void>;
  updateProfileInfo: (payload: UpdateProfilePayload) => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);
const SCHOOL_EMAIL_REQUIRED = 'Vui lòng sử dụng email do trường cấp có đuôi .edu.vn để đăng ký.';

export const FirebaseProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [loading, setLoading] = useState(true);

  const pendingSignUpRef = useRef<Omit<SignUpPayload, 'password'> | null>(null);
  const initializingPromisesRef = useRef<Map<string, Promise<void>>>(new Map());
  const authStateVersionRef = useRef(0);

  const initializeStudentProfile = (firebaseUser: User): Promise<void> => {
    const existingPromise = initializingPromisesRef.current.get(firebaseUser.uid);
    if (existingPromise) return existingPromise;

    const initPromise = (async () => {
      await firebaseUser.getIdToken();

      const email = (firebaseUser.email || '').trim();
      const usesEmailProvider = firebaseUser.providerData.some(
        (provider) => provider.providerId === 'password' || provider.providerId === 'google.com'
      );
      if (!email || !usesEmailProvider) {
        throw new Error(SCHOOL_EMAIL_REQUIRED);
      }

      const userRef = doc(db, 'users', firebaseUser.uid);
      const existingSnap = await getDoc(userRef);
      const pending = pendingSignUpRef.current;
      const hasMatchingPendingSignUp =
        pending?.email.trim().toLowerCase() === (firebaseUser.email || '').toLowerCase();
      if (existingSnap.exists()) {
        if (hasMatchingPendingSignUp) pendingSignUpRef.current = null;
        return;
      }

      const isDefaultAdmin =
        email.trim().toLowerCase() === BOOTSTRAP_ADMIN_EMAIL && firebaseUser.emailVerified === true;
      if (usesEmailProvider && !isEduVnEmail(email) && !isDefaultAdmin) {
        throw new Error(SCHOOL_EMAIL_REQUIRED);
      }

      const autoStudentId =
        pending?.studentIdCode.trim().toUpperCase() ||
        email.split('@')[0]?.replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 12) ||
        `SV${firebaseUser.uid.slice(0, 6).toUpperCase()}`;

      const nowServer = serverTimestamp();
      const batch = writeBatch(db);
      const initLogRef = doc(db, 'users', firebaseUser.uid, 'trust_history', 'INIT');

      batch.set(userRef, {
        uid: firebaseUser.uid,
        student_id_code: autoStudentId,
        email,
        full_name: pending?.fullName.trim() || firebaseUser.displayName || 'Sinh viên mới',
        avatar_url: firebaseUser.photoURL || '',
        role: isDefaultAdmin ? 'admin' : 'student',
        current_trust_score: 100,
        active_holds_count: 0,
        status: 'active',
        suspended_until: null,
        hold_locked_until: null,
        last_trust_ref_id: null,
        created_at: nowServer,
        updated_at: nowServer,
      });

      batch.set(initLogRef, {
        score_change: 0,
        balance_after: 100,
        event_type: 'INIT',
        reference_id: null,
        description: 'Khởi tạo tài khoản sinh viên mới với 100 điểm tín nhiệm gốc',
        created_at: nowServer,
      });

      await batch.commit();
      if (hasMatchingPendingSignUp) pendingSignUpRef.current = null;
    })();

    initializingPromisesRef.current.set(firebaseUser.uid, initPromise);
    return initPromise.finally(() => {
      initializingPromisesRef.current.delete(firebaseUser.uid);
    });
  };

  useEffect(() => {
    let unsubProfile: (() => void) | null = null;

    const unsubscribeAuth = onAuthStateChanged(auth, async (firebaseUser) => {
      const authStateVersion = ++authStateVersionRef.current;
      if (unsubProfile) {
        unsubProfile();
        unsubProfile = null;
      }

      setUser(firebaseUser);
      if (!firebaseUser) {
        setProfile(null);
        setLoading(false);
        return;
      }

      if (
        !firebaseUser.email ||
        !firebaseUser.providerData.some(
          (provider) => provider.providerId === 'password' || provider.providerId === 'google.com'
        )
      ) {
        try {
          await signOut(auth);
        } catch (err) {
          console.error('Error signing out unsupported authentication provider:', err);
        }
        setUser(null);
        setProfile(null);
        setLoading(false);
        return;
      }

      setLoading(true);
      try {
        await initializeStudentProfile(firebaseUser);
      } catch (err) {
        console.error('Error initializing student profile:', err);
        if (authStateVersion === authStateVersionRef.current) {
          setProfile(null);
          setLoading(false);
        }
        return;
      }
      if (authStateVersion !== authStateVersionRef.current) return;

      const userRef = doc(db, 'users', firebaseUser.uid);
      unsubProfile = onSnapshot(
        userRef,
        async (snap) => {
          if (snap.exists()) {
            const userData = snap.data();
            const suspendedUntil = userData.suspended_until;
            if (
              userData.status === 'suspended' &&
              suspendedUntil &&
              typeof suspendedUntil.toMillis === 'function' &&
              suspendedUntil.toMillis() <= Date.now()
            ) {
              try {
                const reactivated = await reactivateExpiredSuspensionIfNeeded(firebaseUser.uid);
                if (reactivated) return;
              } catch (err) {
                console.error('Error reactivating expired account suspension:', err);
              }
            }
            setProfile(normalizeUserDoc(firebaseUser.uid, snap.data(), firebaseUser));
            setLoading(false);
          } else {
            setProfile(null);
            setLoading(false);
          }
        },
        (err) => {
          console.error('Error listening to user profile:', err);
          setProfile(null);
          setLoading(false);
        }
      );
      releaseExpiredHoldsIfAny().catch(() => { });
    });

    return () => {
      if (unsubProfile) unsubProfile();
      unsubscribeAuth();
    };
  }, []);

  const signInWithGoogle = async () => {
    const provider = new GoogleAuthProvider();
    const result = await signInWithPopup(auth, provider);
    const isNewUser = getAdditionalUserInfo(result)?.isNewUser === true;
    const email = result.user.email?.trim().toLowerCase() || '';
    const isVerifiedBootstrapAdmin =
      email === BOOTSTRAP_ADMIN_EMAIL && result.user.emailVerified;

    if (isNewUser && !isEduVnEmail(email) && !isVerifiedBootstrapAdmin) {
      try {
        await result.user.delete();
      } catch (error) {
        await signOut(auth);
        const detail = error instanceof Error ? ` Chi tiết: ${error.message}` : '';
        throw new Error(
          `${SCHOOL_EMAIL_REQUIRED} Không thể xóa tài khoản Google vừa tạo; hãy kiểm tra Firebase Authentication.${detail}`
        );
      }
      throw new Error(SCHOOL_EMAIL_REQUIRED);
    }

    try {
      await initializeStudentProfile(result.user);
    } catch (error) {
      await signOut(auth);
      throw error;
    }
  };

  const signUpWithEmail = async ({
    email,
    password,
    fullName,
    studentIdCode,
  }: SignUpPayload) => {
    if (!isEduVnEmail(email)) {
      throw new Error(SCHOOL_EMAIL_REQUIRED);
    }
    pendingSignUpRef.current = {
      email: email.trim().toLowerCase(),
      fullName,
      studentIdCode,
    };
    const res = await createUserWithEmailAndPassword(auth, email.trim(), password);
    try {
      await initializeStudentProfile(res.user);
    } catch (error) {
      await signOut(auth);
      throw error;
    }
  };

  const signInWithEmail = async (email: string, pass: string) => {
    const result = await signInWithEmailAndPassword(auth, email, pass);
    try {
      await initializeStudentProfile(result.user);
    } catch (error) {
      await signOut(auth);
      throw error;
    }
  };

  const updateProfileInfo = async (payload: UpdateProfilePayload) => {
    if (!user) return;
    await updateDoc(doc(db, 'users', user.uid), {
      full_name: payload.full_name.trim(),
      student_id_code: payload.student_id_code.trim().toUpperCase(),
      updated_at: serverTimestamp(),
    });
  };

  const logout = async () => {
    await signOut(auth);
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        profile,
        loading,
        signInWithGoogle,
        signUpWithEmail,
        signInWithEmail,
        updateProfileInfo,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error('useAuth must be used within a FirebaseProvider');
  }
  return context;
};
