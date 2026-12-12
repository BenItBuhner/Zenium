package app.zen.chromium

import android.content.Context
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.os.Handler
import android.os.Looper
import org.json.JSONArray
import java.net.Inet4Address
import java.net.NetworkInterface

/**
 * Finding a Zenium computer's pairing door on the local network (`core/sync/pairing.ts`; the
 * caller is `AndroidPairing` in src/android/sync.ts). The computer announces
 * `_zenium-pair._tcp` by mDNS while "Add a nearby device" is open; the phone browses for it here
 * with the system's [NsdManager], and also hands the core its own addresses so the core can knock
 * around the network where mDNS is blocked. Nothing here sends anything secret: the pairing
 * itself (keys, the six digits, the sealed link code) is the core's, over `sync.fetch`.
 */
object Nearby {
    const val SERVICE_TYPE = "_zenium-pair._tcp."

    /** This phone's IPv4 addresses on its networks (Wi-Fi, Ethernet), loopback and link-local left out. */
    fun addresses(): JSONArray {
        val out = JSONArray()
        try {
            val interfaces = NetworkInterface.getNetworkInterfaces() ?: return out
            for (nif in interfaces.toList()) {
                if (!nif.isUp || nif.isLoopback) continue
                for (addr in nif.inetAddresses.toList()) {
                    if (addr is Inet4Address && !addr.isLoopbackAddress && !addr.isLinkLocalAddress) {
                        out.put(addr.hostAddress)
                    }
                }
            }
        } catch (_: Exception) {
            // No interfaces to read: the core still has mDNS.
        }
        return out
    }

    /**
     * The doors announced within [timeoutMs], as `[{ name, url }]`. Services are resolved one at a
     * time (the platform's resolver takes one request at a time before API 34). Always replies,
     * once: an empty list when discovery cannot start.
     */
    fun browse(context: Context, timeoutMs: Long, reply: (Any?) -> Unit) {
        val nsd = context.getSystemService(Context.NSD_SERVICE) as? NsdManager
        if (nsd == null) {
            reply(JSONArray())
            return
        }
        val main = Handler(Looper.getMainLooper())
        val results = JSONArray()
        val seen = HashSet<String>()
        val queue = ArrayDeque<NsdServiceInfo>()
        var finished = false
        var resolving = false
        var listener: NsdManager.DiscoveryListener? = null

        fun finish() {
            if (finished) return
            finished = true
            try {
                listener?.let { nsd.stopServiceDiscovery(it) }
            } catch (_: Exception) {
                // Already stopped.
            }
            reply(results)
        }

        fun next() {
            if (finished || resolving) return
            val info = queue.removeFirstOrNull() ?: return
            resolving = true
            @Suppress("DEPRECATION")
            nsd.resolveService(info, object : NsdManager.ResolveListener {
                override fun onResolveFailed(serviceInfo: NsdServiceInfo, errorCode: Int) {
                    main.post {
                        resolving = false
                        next()
                    }
                }

                override fun onServiceResolved(serviceInfo: NsdServiceInfo) {
                    main.post {
                        resolving = false
                        @Suppress("DEPRECATION")
                        val host = serviceInfo.host
                        if (host is Inet4Address && serviceInfo.port in 1..65535) {
                            val url = "http://${host.hostAddress}:${serviceInfo.port}"
                            if (seen.add(url)) {
                                val named = serviceInfo.attributes["name"]?.let { String(it, Charsets.UTF_8) }
                                val name = (named ?: serviceInfo.serviceName ?: "Zenium").take(60)
                                results.put(json("name" to name, "url" to url))
                            }
                        }
                        next()
                    }
                }
            })
        }

        val discovery = object : NsdManager.DiscoveryListener {
            override fun onStartDiscoveryFailed(serviceType: String, errorCode: Int) {
                main.post { finish() }
            }

            override fun onStopDiscoveryFailed(serviceType: String, errorCode: Int) {}

            override fun onDiscoveryStarted(serviceType: String) {}

            override fun onDiscoveryStopped(serviceType: String) {}

            override fun onServiceFound(serviceInfo: NsdServiceInfo) {
                main.post {
                    queue.addLast(serviceInfo)
                    next()
                }
            }

            override fun onServiceLost(serviceInfo: NsdServiceInfo) {}
        }
        listener = discovery
        try {
            nsd.discoverServices(SERVICE_TYPE, NsdManager.PROTOCOL_DNS_SD, discovery)
        } catch (_: Exception) {
            finished = true
            reply(JSONArray())
            return
        }
        main.postDelayed({ finish() }, timeoutMs.coerceIn(500L, 10_000L))
    }
}
