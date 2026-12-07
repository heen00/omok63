// Firebase 웹 앱 설정값
// ---------------------------------------------------------------
// Firebase 콘솔 → 프로젝트 설정(⚙️) → 일반 → "내 앱"의 웹 앱 → "SDK 설정 및 구성" → "구성"
// 에 나오는 값을 아래 따옴표 안에 그대로 붙여 넣으세요.
//
// ⚠️ 콘솔은 `const firebaseConfig = { ... }` 형태로 보여 주지만,
//    이 파일에서는 맨 앞의 `export` 를 꼭 남겨 두세요.
//
// 이 값들은 "어느 Firebase 프로젝트에 연결할지"를 알려 주는 공개 식별자라
// GitHub에 올라가도 괜찮아요(비밀번호·비밀키가 아님). 데이터 보호는 firestore.rules가 담당해요.
//
// 값이 "YOUR_..." 그대로면 앱은 게스트 모드(AI 대전만)로 동작해요.

export const firebaseConfig = {
  apiKey: "AIzaSyDWRy131gFZX2eDiSH3VLI_q-g8oNbqY14",
  authDomain: "omok63-dcf0c.firebaseapp.com",
  projectId: "omok63-dcf0c",
  storageBucket: "omok63-dcf0c.firebasestorage.app",
  messagingSenderId: "168310594288",
  appId: "1:168310594288:web:2978a8613a5295e03a0035",
  measurementId: "G-T2GDQQZ26F",
};
