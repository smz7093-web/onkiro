import type { User } from "firebase/auth";
import {
  collection,
  deleteDoc,
  doc,
  getDocs,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
} from "firebase/firestore";
import {
  deleteObject,
  getDownloadURL,
  ref,
  uploadBytes,
} from "firebase/storage";
import { preparePhoto } from "../diagnosis/photo-file";
import { db, storage } from "../firebase/client";
import {
  STATUSES,
  toHeadInput,
  toInput,
  type VacantHouseInput,
  type VacantHousePhoto,
  type VacantHouseStatus,
  type VillageHeadInput,
} from "./model";

// 빈집 목록 (12/1). vacantHouses/{id}·villageHeads/{영농회}, 대표 사진은 Storage vacantHouses/{id}/{파일}.jpg — 관리자만

interface Stamped {
  updatedByName: string | null;
  updatedAt: Date | null;
}

export interface VacantHouse extends VacantHouseInput, Stamped {
  id: string;
  photo: VacantHousePhoto | null;
}

export type VillageHead = VillageHeadInput & Stamped;

const houses = () => collection(db, "vacantHouses");
const heads = () => collection(db, "villageHeads");

const str = (v: unknown) => (typeof v === "string" ? v : null);
const num = (v: unknown) => (typeof v === "number" ? v : null);
const stamped = (x: Record<string, unknown>): Stamped => ({
  updatedByName: str(x.updatedByName),
  updatedAt: x.updatedAt instanceof Timestamp ? x.updatedAt.toDate() : null,
});

export async function listVacantHouses(): Promise<VacantHouse[]> {
  const snap = await getDocs(houses());
  return snap.docs.map((d): VacantHouse => {
    const x = d.data();
    const photo =
      x.photo && typeof x.photo.path === "string"
        ? { path: x.photo.path as string, name: str(x.photo.name) ?? "" }
        : null;
    return {
      id: d.id,
      address: str(x.address) ?? "",
      addressRoad: str(x.addressRoad),
      addressJibun: str(x.addressJibun),
      pnu: str(x.pnu),
      lat: num(x.lat),
      lng: num(x.lng),
      manageNo: str(x.manageNo),
      ri: str(x.ri),
      village: str(x.village),
      status: STATUSES.includes(x.status)
        ? (x.status as VacantHouseStatus)
        : "new",
      memo: str(x.memo),
      link: str(x.link),
      photo,
      ...stamped(x),
    };
  });
}

export async function listVillageHeads(): Promise<VillageHead[]> {
  const snap = await getDocs(heads());
  return snap.docs
    .map((d): VillageHead => {
      const x = d.data();
      return {
        unit: d.id,
        name: str(x.name),
        phone: str(x.phone),
        memo: str(x.memo),
        estimate: num(x.estimate),
        ...stamped(x),
      };
    })
    .sort((a, b) => a.unit.localeCompare(b.unit, "ko", { numeric: true }));
}

export const vacantPhotoUrl = (path: string) =>
  getDownloadURL(ref(storage, path));

const randomId = () =>
  `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`.replace(
    /[^a-z0-9]/g,
    "",
  );

// 사진을 줄이고 위치정보를 지운 뒤 올린다 (진단 사진과 같은 처리)
async function uploadPhoto(id: string, file: File): Promise<VacantHousePhoto> {
  const { blob } = await preparePhoto(file);
  const path = `vacantHouses/${id}/${randomId()}.jpg`;
  await uploadBytes(ref(storage, path), blob, { contentType: "image/jpeg" });
  return { path, name: file.name.slice(-200) };
}

const removePhoto = (p: VacantHousePhoto | null) =>
  p ? deleteObject(ref(storage, p.path)).catch(() => {}) : Promise.resolve();

const by = (user: User, userName: string | null) => ({
  updatedBy: user.uid,
  updatedByName: userName,
  updatedAt: serverTimestamp(),
});

const created = (user: User) => ({
  createdBy: user.uid,
  createdAt: serverTimestamp(),
});

export async function createVacantHouse(
  input: VacantHouseInput,
  photoFile: File | null,
  user: User,
  userName: string | null,
): Promise<string> {
  const r = doc(houses());
  const photo = photoFile ? await uploadPhoto(r.id, photoFile) : null;
  try {
    await setDoc(r, {
      ...toInput(input),
      photo,
      ...created(user),
      ...by(user, userName),
    });
  } catch (e) {
    await removePhoto(photo);
    throw e;
  }
  return r.id;
}

// newPhoto: 새 사진으로 바꿈, removePhoto: 사진만 지움
export async function updateVacantHouse(
  house: VacantHouse,
  input: VacantHouseInput,
  change: { newPhoto: File | null; removePhoto: boolean },
  user: User,
  userName: string | null,
) {
  let photo = house.photo;
  let old: VacantHousePhoto | null = null;
  if (change.newPhoto) {
    photo = await uploadPhoto(house.id, change.newPhoto);
    old = house.photo;
  } else if (change.removePhoto) {
    photo = null;
    old = house.photo;
  }
  try {
    await updateDoc(doc(houses(), house.id), {
      ...toInput(input),
      photo,
      ...by(user, userName),
    });
  } catch (e) {
    if (change.newPhoto) await removePhoto(photo);
    throw e;
  }
  await removePhoto(old);
}

export async function setVacantStatus(
  house: VacantHouse,
  status: VacantHouseStatus,
  user: User,
  userName: string | null,
) {
  await updateDoc(doc(houses(), house.id), { status, ...by(user, userName) });
}

export async function deleteVacantHouse(house: VacantHouse) {
  await deleteDoc(doc(houses(), house.id));
  await removePhoto(house.photo);
}

// 영농회 이장님. existing이면 성함·연락처·메모만 바꾼다(처음 만든 기록은 그대로)
export async function saveVillageHead(
  input: VillageHeadInput,
  existing: boolean,
  user: User,
  userName: string | null,
) {
  const r = doc(heads(), input.unit);
  if (existing)
    await updateDoc(r, { ...toHeadInput(input), ...by(user, userName) });
  else
    await setDoc(r, {
      ...toHeadInput(input),
      ...created(user),
      ...by(user, userName),
    });
}

export const deleteVillageHead = (unit: string) =>
  deleteDoc(doc(heads(), unit));
