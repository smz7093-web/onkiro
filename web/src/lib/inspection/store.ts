import type { User } from "firebase/auth";
import {
  doc,
  getDoc,
  serverTimestamp,
  setDoc,
  Timestamp,
} from "firebase/firestore";
import {
  deleteObject,
  getDownloadURL,
  ref,
  uploadBytes,
} from "firebase/storage";
import { db, storage } from "../firebase/client";
import { readInspection, type Inspection, type InspectionPhoto } from "./model";

// 현장진단 결과 (CON-03, task.md 11.5). consultations/{상담}/inspection/current 한 문서,
// 현장 사진은 Storage consultations/{상담}/inspection/… (공사비 검수 권한자가 올리고, 상담 담당자도 본다)

const docOf = (cid: string) =>
  doc(db, "consultations", cid, "inspection", "current");

export interface SavedInspection {
  value: Inspection;
  updatedByName: string | null;
  updatedAt: Date | null;
}

export async function loadInspection(
  cid: string,
): Promise<SavedInspection | null> {
  const s = await getDoc(docOf(cid));
  if (!s.exists()) return null;
  const d = s.data();
  const value = readInspection(d);
  if (!value) return null;
  return {
    value,
    updatedByName: (d.updatedByName as string) ?? null,
    updatedAt: d.updatedAt instanceof Timestamp ? d.updatedAt.toDate() : null,
  };
}

const safeName = (name: string) =>
  name.replace(/[^\w.\-가-힣]+/g, "_").slice(-80) || "photo";

export const inspectionPhotoUrl = (path: string) =>
  getDownloadURL(ref(storage, path));

export async function saveInspection(
  cid: string,
  value: Inspection,
  newPhotos: File[],
  removed: InspectionPhoto[],
  user: User,
  userName: string | null,
) {
  const added: InspectionPhoto[] = [];
  for (const f of newPhotos) {
    const path = `consultations/${cid}/inspection/${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}-${safeName(f.name)}`;
    await uploadBytes(ref(storage, path), f, { contentType: f.type });
    added.push({ path, name: f.name, contentType: f.type, size: f.size });
  }
  const photos = [
    ...value.photos.filter((p) => !removed.some((r) => r.path === p.path)),
    ...added,
  ];
  // Firestore는 undefined를 못 받는다
  const clean = JSON.parse(JSON.stringify({ ...value, photos })) as Inspection;
  await setDoc(docOf(cid), {
    ...clean,
    updatedBy: user.uid,
    updatedByName: userName,
    updatedAt: serverTimestamp(),
  });
  await Promise.all(
    removed.map((p) => deleteObject(ref(storage, p.path)).catch(() => {})),
  );
}
