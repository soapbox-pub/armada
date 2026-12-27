//! A DM call as Vector runs it (`vector-core` `calls/session.rs`): one connection
//! on `vector/call/1`, a bidirectional control stream of length-prefixed JSON whose
//! first message names the call, the audio in datagrams, and one unidirectional
//! stream per video frame.
//!
//! As dumb as the other two halves: what the controls mean, the datagram header and
//! the media are `src/lib/irohVoice/dmCall.ts`; who is called, `src/lib/dmCall.ts`.

use std::cell::RefCell;
use std::rc::Rc;
use std::time::Duration;

use futures_util::future::{select, Either};
use futures_util::lock::Mutex;
use iroh::endpoint::{Connection, ConnectionError, QuicTransportConfig, RecvStream, SendStream, VarInt};
use iroh::{Endpoint, EndpointAddr, RelayMode, RelayUrl, TransportAddr};
use wasm_bindgen::prelude::*;

use crate::voice::{browser_relay, default_relays, ship};
use crate::{err, wasm_sleep};

/// Vector's `CALL_ALPN`.
const CALL_ALPN: &[u8] = b"vector/call/1";
/// Vector's `MAX_CONTROL_LEN`.
const MAX_CONTROL: usize = 4096;
/// Vector's `CONNECT_TIMEOUT`.
const CONNECT_TIMEOUT_MS: i32 = 20_000;
const HELLO_TIMEOUT_MS: i32 = 10_000;
/// Vector's `MAX_VIDEO_FRAME` (its frame header included).
const MAX_FRAME: usize = 1024 * 1024;
/// Vector's `INBOUND_FRAME_TIMEOUT`.
const FRAME_TIMEOUT_MS: i32 = 2_000;

struct Link {
    conn: Connection,
    control: Rc<Mutex<SendStream>>,
}

struct Shared {
    link: RefCell<Option<Link>>,
    /// The call an inbound connection's Hello must name; None while none is awaited.
    expected: RefCell<Option<String>>,
    on_open: js_sys::Function,
    on_control: js_sys::Function,
    on_datagram: js_sys::Function,
    on_stream: js_sys::Function,
    on_closed: js_sys::Function,
}

#[wasm_bindgen]
pub struct CallNode {
    endpoint: Endpoint,
    /// The hosts a peer may be dialled through (Vector `dialable`).
    trusted: Vec<String>,
    shared: Rc<Shared>,
}

#[wasm_bindgen]
impl CallNode {
    /// Bind one call's endpoint, homed on `relays` (empty: iroh's defaults). Refused when
    /// no relay answers, since nobody could reach it.
    ///
    /// `on_open()` when the call's connection is up, `on_control(json)` per control message,
    /// `on_datagram(bytes)`, `on_stream(bytes)` per whole video frame or `on_stream(undefined)`
    /// for one that broke off, and `on_closed("hangup" | "disconnected")` once.
    pub async fn bind(
        relays: Vec<String>,
        on_open: js_sys::Function,
        on_control: js_sys::Function,
        on_datagram: js_sys::Function,
        on_stream: js_sys::Function,
        on_closed: js_sys::Function,
    ) -> Result<CallNode, JsError> {
        let urls: Vec<RelayUrl> = if relays.is_empty() {
            default_relays()
        } else {
            relays.iter().filter_map(|r| r.parse().ok()).collect()
        };
        if urls.is_empty() {
            return Err(JsError::new("no usable relay"));
        }
        let transport = QuicTransportConfig::builder()
            .keep_alive_interval(Duration::from_secs(5))
            .max_idle_timeout(Some(
                Duration::from_secs(30).try_into().map_err(|_| JsError::new("idle timeout out of range"))?,
            ))
            .send_observed_address_reports(false)
            .receive_observed_address_reports(false)
            .stream_receive_window(VarInt::from_u32(512 * 1024))
            .receive_window(VarInt::from_u32(2 * 1024 * 1024))
            .max_concurrent_uni_streams(VarInt::from_u32(256))
            .datagram_send_buffer_size(4096)
            .build();
        let endpoint = Endpoint::builder(iroh::endpoint::presets::Minimal)
            .relay_mode(RelayMode::Custom(urls.iter().map(browser_relay).collect()))
            .alpns(vec![CALL_ALPN.to_vec()])
            .transport_config(transport)
            .bind()
            .await
            .map_err(err)?;
        let homed = matches!(
            select(std::pin::pin!(endpoint.online()), std::pin::pin!(wasm_sleep(8_000))).await,
            Either::Left(_)
        );
        if !homed {
            endpoint.close().await;
            return Err(JsError::new("no relay answered"));
        }
        let shared = Rc::new(Shared {
            link: RefCell::new(None),
            expected: RefCell::new(None),
            on_open,
            on_control,
            on_datagram,
            on_stream,
            on_closed,
        });
        let (ep, sh) = (endpoint.clone(), shared.clone());
        wasm_bindgen_futures::spawn_local(async move {
            while let Some(incoming) = ep.accept().await {
                let sh = sh.clone();
                wasm_bindgen_futures::spawn_local(async move {
                    if let Ok(conn) = incoming.await {
                        take_inbound(&sh, conn).await;
                    }
                });
            }
        });
        let trusted = urls.iter().chain(default_relays().iter()).filter_map(host).collect();
        Ok(CallNode { endpoint, trusted, shared })
    }

    /// Our address as JSON: base32'd by the page into `call-node-addr`. Relay paths only.
    #[wasm_bindgen(js_name = nodeAddrJson)]
    pub fn node_addr_json(&self) -> Result<String, JsError> {
        let mut addr = self.endpoint.addr();
        addr.addrs.retain(|a| matches!(a, TransportAddr::Relay(_)));
        serde_json::to_string(&addr).map_err(err)
    }

    /// Wait for the caller to dial: only a connection whose Hello names `call_id` is taken.
    pub fn expect(&self, call_id: String) {
        *self.shared.expected.borrow_mut() = Some(call_id);
    }

    /// Dial the peer that answered. Resolves once the call is up.
    pub async fn dial(&self, addr_json: &str, call_id: String) -> Result<(), JsError> {
        let peer: EndpointAddr = serde_json::from_str(addr_json).map_err(err)?;
        let addr = dialable(peer, &self.trusted);
        if addr.addrs.is_empty() {
            return Err(JsError::new("the peer names no relay we use"));
        }
        let hello = serde_json::json!({ "t": "hello", "call_id": call_id }).to_string();
        let connect = async {
            let conn = self.endpoint.connect(addr, CALL_ALPN).await.map_err(|e| e.to_string())?;
            let (mut send, recv) = conn.open_bi().await.map_err(|e| e.to_string())?;
            write_control(&mut send, &hello).await?;
            Ok::<_, String>((conn, send, recv))
        };
        let up = match select(std::pin::pin!(connect), std::pin::pin!(wasm_sleep(CONNECT_TIMEOUT_MS))).await {
            Either::Left((Ok((conn, send, recv)), _)) => {
                if attach(&self.shared, conn, send, recv) {
                    Ok(())
                } else {
                    Err(JsError::new("already connected"))
                }
            }
            Either::Left((Err(e), _)) => Err(JsError::new(&e)),
            Either::Right(_) => Err(JsError::new("dial timed out")),
        };
        up
    }

    pub fn send(&self, datagram: Vec<u8>) -> bool {
        self.conn().is_some_and(|c| c.send_datagram(datagram.into()).is_ok())
    }

    /// One video frame on a stream of its own; resolves whether it landed in time.
    #[wasm_bindgen(js_name = sendStream)]
    pub async fn send_stream(&self, bytes: Vec<u8>, priority: i32, stale_ms: i32) -> bool {
        match self.conn() {
            Some(conn) => ship(&conn, bytes, priority, stale_ms).await,
            None => false,
        }
    }

    /// One control message, in the order they are given.
    #[wasm_bindgen(js_name = sendControl)]
    pub async fn send_control(&self, json: String) -> bool {
        let control = self.shared.link.borrow().as_ref().map(|l| l.control.clone());
        let Some(control) = control else { return false };
        let mut send = control.lock().await;
        write_control(&mut send, &json).await.is_ok()
    }

    /// Hang up: Vector's Bye, then a close saying the same, then the endpoint.
    pub async fn close(&self) {
        *self.shared.expected.borrow_mut() = None;
        let link = self.shared.link.borrow_mut().take();
        if let Some(link) = link {
            let bye = async {
                let mut send = link.control.lock().await;
                let _ = write_control(&mut send, r#"{"t":"bye"}"#).await;
            };
            select(std::pin::pin!(bye), std::pin::pin!(wasm_sleep(1_000))).await;
            link.conn.close(0u32.into(), b"bye");
        }
        self.endpoint.close().await;
    }

    fn conn(&self) -> Option<Connection> {
        self.shared.link.borrow().as_ref().map(|l| l.conn.clone())
    }
}

/// An inbound connection is the call's only if its Hello names the one awaited.
async fn take_inbound(shared: &Rc<Shared>, conn: Connection) {
    let handshake = async {
        let (send, mut recv) = conn.accept_bi().await.ok()?;
        let hello = read_control(&mut recv).await?;
        Some((send, recv, hello))
    };
    let got = match select(std::pin::pin!(handshake), std::pin::pin!(wasm_sleep(HELLO_TIMEOUT_MS))).await {
        Either::Left((got, _)) => got,
        Either::Right(_) => None,
    };
    let Some((send, recv, hello)) = got else {
        conn.close(1u32.into(), b"no hello");
        return;
    };
    let named = hello_call_id(&hello);
    if named.is_none() || *shared.expected.borrow() != named {
        conn.close(2u32.into(), b"not expected");
        return;
    }
    attach(shared, conn, send, recv);
}

fn attach(shared: &Rc<Shared>, conn: Connection, send: SendStream, mut recv: RecvStream) -> bool {
    {
        let mut link = shared.link.borrow_mut();
        if link.is_some() {
            conn.close(2u32.into(), b"already connected");
            return false;
        }
        *link = Some(Link { conn: conn.clone(), control: Rc::new(Mutex::new(send)) });
    }
    *shared.expected.borrow_mut() = None;
    let _ = shared.on_open.call0(&JsValue::NULL);

    let sh = shared.clone();
    wasm_bindgen_futures::spawn_local(async move {
        while let Some(json) = read_control(&mut recv).await {
            let _ = sh.on_control.call1(&JsValue::NULL, &JsValue::from_str(&json));
        }
    });
    // One stream at a time: Vector opens them in frame order, and a delta that
    // overtakes the one before it breaks the picture.
    let (sh, streams) = (shared.clone(), conn.clone());
    wasm_bindgen_futures::spawn_local(async move {
        while let Ok(mut s) = streams.accept_uni().await {
            let whole = match select(std::pin::pin!(s.read_to_end(MAX_FRAME)), std::pin::pin!(wasm_sleep(FRAME_TIMEOUT_MS))).await {
                Either::Left((Ok(bytes), _)) => Some(bytes),
                _ => None,
            };
            let arg = match &whole {
                Some(bytes) => js_sys::Uint8Array::from(&bytes[..]).into(),
                None => {
                    let _ = s.stop(VarInt::from_u32(3));
                    JsValue::UNDEFINED
                }
            };
            let _ = sh.on_stream.call1(&JsValue::NULL, &arg);
        }
    });
    let sh = shared.clone();
    wasm_bindgen_futures::spawn_local(async move {
        while let Ok(datagram) = conn.read_datagram().await {
            let _ = sh.on_datagram.call1(&JsValue::NULL, &js_sys::Uint8Array::from(&datagram[..]));
        }
        let reason = match conn.closed().await {
            ConnectionError::ApplicationClosed(ac) if ac.reason.as_ref() == b"bye" => "hangup",
            _ => "disconnected",
        };
        // Ours to report only if we didn't hang up ourselves.
        if sh.link.borrow_mut().take().is_some() {
            let _ = sh.on_closed.call1(&JsValue::NULL, &JsValue::from_str(reason));
        }
    });
    true
}

async fn write_control(send: &mut SendStream, json: &str) -> Result<(), String> {
    let framed = frame_control(json).ok_or("control message too large")?;
    send.write_all(&framed).await.map_err(|e| e.to_string())
}

/// Vector's framing: a big-endian u16 length, then the JSON.
fn frame_control(json: &str) -> Option<Vec<u8>> {
    if json.is_empty() || json.len() > MAX_CONTROL {
        return None;
    }
    let mut out = (json.len() as u16).to_be_bytes().to_vec();
    out.extend_from_slice(json.as_bytes());
    Some(out)
}

async fn read_control(recv: &mut RecvStream) -> Option<String> {
    let mut len = [0u8; 2];
    recv.read_exact(&mut len).await.ok()?;
    let len = u16::from_be_bytes(len) as usize;
    if len == 0 || len > MAX_CONTROL {
        return None;
    }
    let mut body = vec![0u8; len];
    recv.read_exact(&mut body).await.ok()?;
    String::from_utf8(body).ok()
}

fn hello_call_id(json: &str) -> Option<String> {
    let v: serde_json::Value = serde_json::from_str(json).ok()?;
    if v.get("t")?.as_str()? != "hello" {
        return None;
    }
    Some(v.get("call_id")?.as_str()?.to_string())
}

fn host(url: &RelayUrl) -> Option<String> {
    url.host_str().map(|h| h.trim_end_matches('.').to_ascii_lowercase())
}

/// A peer's address reduced to relays we already use: one it names itself would be a
/// server of its choosing that we connect to.
fn dialable(peer: EndpointAddr, trusted: &[String]) -> EndpointAddr {
    EndpointAddr {
        id: peer.id,
        addrs: peer
            .addrs
            .into_iter()
            .filter_map(|a| match a {
                TransportAddr::Relay(url) if host(&url).is_some_and(|h| trusted.contains(&h)) => {
                    Some(TransportAddr::Relay(browser_relay(&url)))
                }
                _ => None,
            })
            .collect(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_control_message_is_framed_as_vector_reads_it() {
        assert_eq!(frame_control(r#"{"t":"bye"}"#).unwrap()[..3], [0, 11, b'{']);
        assert!(frame_control("").is_none());
        assert!(frame_control(&"x".repeat(MAX_CONTROL + 1)).is_none());
    }

    #[test]
    fn only_a_hello_names_a_call() {
        assert_eq!(hello_call_id(r#"{"t":"hello","call_id":"abc"}"#).as_deref(), Some("abc"));
        assert!(hello_call_id(r#"{"t":"mute","on":true}"#).is_none());
        assert!(hello_call_id("nonsense").is_none());
    }

    #[test]
    fn a_peer_is_dialled_only_through_a_relay_we_use() {
        let ours = default_relays();
        let trusted: Vec<String> = ours.iter().filter_map(host).collect();
        let id = iroh::SecretKey::from_bytes(&[7; 32]).public();
        let theirs: RelayUrl = "https://relay.attacker.example/".parse().unwrap();
        let addr = EndpointAddr {
            id,
            addrs: [
                TransportAddr::Relay(theirs),
                TransportAddr::Relay(ours[0].clone()),
                TransportAddr::Ip("203.0.113.9:4433".parse().unwrap()),
            ]
            .into_iter()
            .collect(),
        };
        let kept: Vec<_> = dialable(addr, &trusted).addrs.into_iter().collect();
        assert_eq!(kept, vec![TransportAddr::Relay(browser_relay(&ours[0]))]);
    }
}
