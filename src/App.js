import React, { useState, useRef, useEffect } from 'react';
import io from 'socket.io-client';

const SERVER_URL = process.env.REACT_APP_SERVER_URL || 'http://localhost:3001';

function App() {
  const [socket, setSocket] = useState(null);
  const [isInCall, setIsInCall] = useState(false);
  const [meetingId, setMeetingId] = useState('');
  const [users, setUsers] = useState([]);
  const [stats, setStats] = useState({});
  const [isAudioMuted, setIsAudioMuted] = useState(false);
  const [isVideoMuted, setIsVideoMuted] = useState(false);
  const [error, setError] = useState('');

  const localVideoRef = useRef(null);
  const remoteVideosRef = useRef({});
  const peerConnectionsRef = useRef({});
  const localStreamRef = useRef(null);

  useEffect(() => {
    const newSocket = io(SERVER_URL);
    setSocket(newSocket);

    newSocket.on('connect', () => console.log('Connected to server'));
    newSocket.on('user-joined', ({ id, users: roomUsers }) => {
      setUsers(roomUsers);
      if (isInCall && id !== newSocket.id) createPeerConnection(id);
    });
    newSocket.on('user-left', ({ id, users: roomUsers }) => {
      setUsers(roomUsers);
      if (peerConnectionsRef.current[id]) {
        peerConnectionsRef.current[id].close();
        delete peerConnectionsRef.current[id];
        delete remoteVideosRef.current[id];
        setStats(prev => { const newStats = { ...prev }; delete newStats[id]; return newStats; });
      }
    });
    newSocket.on('offer', async ({ offer, from }) => handleOffer(offer, from));
    newSocket.on('answer', async ({ answer, from }) => handleAnswer(answer, from));
    newSocket.on('ice-candidate', async ({ candidate, from }) => handleIceCandidate(candidate, from));
    newSocket.on('error', (msg) => setError(msg));

    return () => newSocket.disconnect();
  }, [isInCall]);

  const startCall = async () => {
    if (!meetingId.trim()) {
      setError('Please enter a meeting ID');
      return;
    }
    setError('');
    setIsInCall(true);
    socket.emit('join-room', meetingId);

    try {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        throw new Error('getUserMedia not supported');
      }
      const stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
      localStreamRef.current = stream;
      localVideoRef.current.srcObject = stream;
      users.filter(id => id !== socket.id).forEach(userId => createPeerConnection(userId));
    } catch (err) {
      setError('Failed to access camera/microphone: ' + err.message);
      setIsInCall(false);
    }
  };

  const createPeerConnection = (userId) => {
    const pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] });
    peerConnectionsRef.current[userId] = pc;
    remoteVideosRef.current[userId] = React.createRef();

    localStreamRef.current?.getTracks().forEach(track => pc.addTrack(track, localStreamRef.current));

    pc.ontrack = (event) => {
      if (remoteVideosRef.current[userId].current) {
        remoteVideosRef.current[userId].current.srcObject = event.streams[0];
      }
    };

    pc.onicecandidate = (event) => {
      if (event.candidate) socket.emit('ice-candidate', { candidate: event.candidate, roomId: meetingId });
    };

    pc.oniceconnectionstatechange = () => {
      if (pc.iceConnectionState === 'failed') pc.restartIce();
    };

    startStatsPolling(pc, userId);
    createOffer(userId); // Initiate offer to new user
  };

  const createOffer = async (userId) => {
    const pc = peerConnectionsRef.current[userId];
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    socket.emit('offer', { offer, roomId: meetingId });
  };

  const handleOffer = async (offer, from) => {
    if (!peerConnectionsRef.current[from]) createPeerConnection(from);
    const pc = peerConnectionsRef.current[from];
    await pc.setRemoteDescription(new RTCSessionDescription(offer));
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    socket.emit('answer', { answer, roomId: meetingId });
  };

  const handleAnswer = async (answer, from) => {
    const pc = peerConnectionsRef.current[from];
    if (pc) await pc.setRemoteDescription(new RTCSessionDescription(answer));
  };

  const handleIceCandidate = async (candidate, from) => {
    const pc = peerConnectionsRef.current[from];
    if (pc && candidate) await pc.addIceCandidate(new RTCIceCandidate(candidate));
  };

  const startStatsPolling = (pc, userId) => {
    const interval = setInterval(async () => {
      if (!pc) return clearInterval(interval);
      const statsReport = await pc.getStats();
      let latency = 'N/A';
      let packetLoss = 'N/A';
      statsReport.forEach(report => {
        if (report.type === 'candidate-pair' && report.state === 'succeeded') {
          latency = report.currentRoundTripTime ? `${(report.currentRoundTripTime * 1000).toFixed(0)} ms` : 'N/A';
        }
        if (report.type === 'remote-inbound-rtp' && report.kind === 'video') {
          packetLoss = report.packetsLost ? `${report.packetsLost}` : 'N/A';
        }
      });
      setStats(prev => ({ ...prev, [userId]: { latency, packetLoss } }));
    }, 2000);
    return () => clearInterval(interval);
  };

  const toggleAudio = () => {
    if (localStreamRef.current) {
      localStreamRef.current.getAudioTracks()[0].enabled = !isAudioMuted;
      setIsAudioMuted(!isAudioMuted);
    }
  };

  const toggleVideo = () => {
    if (localStreamRef.current) {
      localStreamRef.current.getVideoTracks()[0].enabled = !isVideoMuted;
      setIsVideoMuted(!isVideoMuted);
    }
  };

  const leaveCall = () => {
    setIsInCall(false);
    Object.values(peerConnectionsRef.current).forEach(pc => pc.close());
    peerConnectionsRef.current = {};
    remoteVideosRef.current = {};
    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach(track => track.stop());
      localStreamRef.current = null;
    }
    localVideoRef.current.srcObject = null;
    setUsers([]);
    setStats({});
    setMeetingId('');
  };

  return (
    <div style={{ textAlign: 'center', padding: '20px', fontFamily: 'Arial, sans-serif' }}>
      <h1 style={{ color: '#333' }}>Video Call App</h1>
      {error && <p style={{ color: 'red' }}>{error}</p>}
      {!isInCall ? (
        <div style={{ maxWidth: '400px', margin: '0 auto' }}>
          <label htmlFor="meetingId">Enter Meeting ID:</label>
          <input
            id="meetingId"
            type="text"
            value={meetingId}
            onChange={(e) => setMeetingId(e.target.value)}
            placeholder="e.g., my-meeting-123"
            style={{ display: 'block', margin: '10px auto', padding: '10px', width: '100%', boxSizing: 'border-box' }}
          />
          <button onClick={startCall} style={{ padding: '10px 20px', background: '#4CAF50', color: 'white', border: 'none', cursor: 'pointer' }}>
            Join Call
          </button>
        </div>
      ) : (
        <>
          <p>Meeting ID: {meetingId} | Users: {users.length}</p>
          <button onClick={leaveCall} style={{ padding: '10px 20px', background: '#f44336', color: 'white', border: 'none', cursor: 'pointer', margin: '10px' }}>
            Leave Call
          </button>
          <button onClick={toggleAudio} style={{ padding: '10px 20px', background: isAudioMuted ? '#f44336' : '#2196F3', color: 'white', border: 'none', cursor: 'pointer' }}>
            {isAudioMuted ? 'Unmute Audio' : 'Mute Audio'}
          </button>
          <button onClick={toggleVideo} style={{ padding: '10px 20px', background: isVideoMuted ? '#f44336' : '#2196F3', color: 'white', border: 'none', cursor: 'pointer' }}>
            {isVideoMuted ? 'Unmute Video' : 'Mute Video'}
          </button>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: '20px', marginTop: '20px' }}>
            <div>
              <h3>Local Video</h3>
              <video ref={localVideoRef} autoPlay muted playsInline style={{ width: '100%', border: '1px solid #ccc', borderRadius: '8px' }} />
            </div>
            {users.filter(id => id !== socket.id).map(userId => (
              <div key={userId}>
                <h3>Remote User {userId.slice(0, 4)}</h3>
                <video ref={remoteVideosRef.current[userId]} autoPlay playsInline style={{ width: '100%', border: '1px solid #ccc', borderRadius: '8px' }} />
                {stats[userId] && (
                  <div style={{ marginTop: '10px' }}>
                    <p>Latency: {stats[userId].latency}</p>
                    <p>Packet Loss: {stats[userId].packetLoss}</p>
                  </div>
                )}
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

export default App;