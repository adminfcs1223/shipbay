// The back camera of an iPad, phone or laptop. Needs a yes the first time; says in plain words why when it cannot start.
export async function openCamera(video, width = 1920, height = 1440) {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error('This browser does not give web pages the camera.');
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: width }, height: { ideal: height } } }); }
  catch (e) { throw new Error(e.name === 'NotAllowedError' ? 'The camera is blocked. On the iPad: tap the page button in the address bar, Website Settings, Camera, Allow. Then try again.' : e.name === 'NotFoundError' ? 'No camera was found.' : 'The camera did not start. Close other apps that use it and try again.'); }
  if (!video.isConnected) { stream.getTracks().forEach((t) => t.stop()); return () => {}; }
  video.srcObject = stream; await video.play().catch(() => {});
  return () => { stream.getTracks().forEach((t) => t.stop()); video.srcObject = null; };
}
