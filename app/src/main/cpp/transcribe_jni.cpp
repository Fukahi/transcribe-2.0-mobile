#include <jni.h>
#include <android/log.h>

#include <algorithm>
#include <atomic>
#include <cstdint>
#include <cstdio>
#include <cmath>
#include <cstring>
#include <exception>
#include <limits>
#include <mutex>
#include <sstream>
#include <string>
#include <vector>

#include "transcribe.h"
#include "transcribe/vad.h"

#define LOG_TAG "TranscribeJNI"
#define LOGI(...) __android_log_print(ANDROID_LOG_INFO, LOG_TAG, __VA_ARGS__)
#define LOGE(...) __android_log_print(ANDROID_LOG_ERROR, LOG_TAG, __VA_ARGS__)

namespace {

// Upper safety bounds: 60 minutes @ 16 kHz = 57,600,000 samples
constexpr int32_t MAX_PCM_SAMPLES = 16000 * 60 * 60;
constexpr int32_t MAX_VAD_SEGMENTS = 100000;
constexpr int32_t MAX_THREADS = 16;

std::mutex g_asr_mutex;
transcribe_model* g_asr_model = nullptr;
transcribe_session* g_asr_session = nullptr;
int g_asr_threads = 4;
std::atomic<bool> g_asr_abort{false};

bool asr_abort_callback(void* /*user_data*/) {
    return g_asr_abort.load(std::memory_order_relaxed);
}

std::mutex g_vad_mutex;
transcribe_model* g_vad_model = nullptr;
transcribe_vad_session* g_vad_session = nullptr;

// Safe UTF-8 -> UTF-16 conversion so supplementary Unicode (emoji, rare kanji)
// never trips JNI Modified UTF-8 rules in NewStringUTF.
jstring utf8_to_jstring(JNIEnv* env, const std::string& utf8) {
    std::vector<jchar> u16;
    u16.reserve(utf8.size());
    const unsigned char* s = reinterpret_cast<const unsigned char*>(utf8.data());
    size_t i = 0;
    const size_t n = utf8.size();

    while (i < n) {
        uint32_t cp = 0xFFFD;
        unsigned char b0 = s[i];
        if (b0 < 0x80) {
            cp = b0;
            i += 1;
        } else if ((b0 & 0xE0) == 0xC0 && i + 1 < n && (s[i + 1] & 0xC0) == 0x80) {
            uint32_t v = ((b0 & 0x1Fu) << 6) | (s[i + 1] & 0x3Fu);
            cp = (v >= 0x80) ? v : 0xFFFD;
            i += 2;
        } else if ((b0 & 0xF0) == 0xE0 && i + 2 < n &&
                   (s[i + 1] & 0xC0) == 0x80 && (s[i + 2] & 0xC0) == 0x80) {
            uint32_t v = ((b0 & 0x0Fu) << 12) | ((s[i + 1] & 0x3Fu) << 6) | (s[i + 2] & 0x3Fu);
            cp = (v >= 0x800 && !(v >= 0xD800 && v <= 0xDFFF)) ? v : 0xFFFD;
            i += 3;
        } else if ((b0 & 0xF8) == 0xF0 && i + 3 < n &&
                   (s[i + 1] & 0xC0) == 0x80 && (s[i + 2] & 0xC0) == 0x80 && (s[i + 3] & 0xC0) == 0x80) {
            uint32_t v = ((b0 & 0x07u) << 18) | ((s[i + 1] & 0x3Fu) << 12) |
                         ((s[i + 2] & 0x3Fu) << 6) | (s[i + 3] & 0x3Fu);
            cp = (v >= 0x10000 && v <= 0x10FFFF) ? v : 0xFFFD;
            i += 4;
        } else {
            i += 1;
        }

        if (cp <= 0xFFFF) {
            u16.push_back(static_cast<jchar>(cp));
        } else {
            cp -= 0x10000;
            u16.push_back(static_cast<jchar>(0xD800 + (cp >> 10)));
            u16.push_back(static_cast<jchar>(0xDC00 + (cp & 0x3FF)));
        }
    }

    return env->NewString(u16.empty() ? nullptr : u16.data(), static_cast<jsize>(u16.size()));
}

// NaN/Inf are not valid JSON numbers; clamp them to 0 before serialising.
template <typename T>
T finite_or_zero(T v) {
    return std::isfinite(v) ? v : static_cast<T>(0);
}

std::string json_escape(const char* s) {
    if (!s) return "";
    std::string out;
    out.reserve(std::strlen(s) + 16);
    for (const unsigned char* p = reinterpret_cast<const unsigned char*>(s); *p; ++p) {
        unsigned char c = *p;
        switch (c) {
            case '"':  out += "\\\""; break;
            case '\\': out += "\\\\"; break;
            case '\b': out += "\\b";  break;
            case '\f': out += "\\f";  break;
            case '\n': out += "\\n";  break;
            case '\r': out += "\\r";  break;
            case '\t': out += "\\t";  break;
            default:
                if (c < 0x20) {
                    char buf[8];
                    std::snprintf(buf, sizeof(buf), "\\u%04x", c);
                    out += buf;
                } else {
                    out.push_back(static_cast<char>(c));
                }
        }
    }
    return out;
}

std::string error_json(const std::string& msg) {
    return "{\"ok\":false,\"error\":\"" + json_escape(msg.c_str()) + "\"}";
}

} // namespace

extern "C" {

JNIEXPORT jstring JNICALL
Java_io_github_fukahi_transcribe2mobilejp_nativebridge_TranscribeBridge_nativeVersion(
        JNIEnv* env, jobject /*thiz*/) {
    try {
        const char* ver = transcribe_version();
        return utf8_to_jstring(env, ver ? ver : "unknown");
    } catch (...) {
        return utf8_to_jstring(env, "unknown");
    }
}

JNIEXPORT jboolean JNICALL
Java_io_github_fukahi_transcribe2mobilejp_nativebridge_TranscribeBridge_nativeInitModel(
        JNIEnv* env, jobject /*thiz*/, jstring jPath, jint threads) {
    if (!jPath) return JNI_FALSE;
    try {
        const char* path = env->GetStringUTFChars(jPath, nullptr);
        if (!path || env->ExceptionCheck()) return JNI_FALSE;
        std::string model_path(path);
        env->ReleaseStringUTFChars(jPath, path);

        std::lock_guard<std::mutex> lock(g_asr_mutex);

        if (g_asr_session) {
            transcribe_session_free(g_asr_session);
            g_asr_session = nullptr;
        }
        if (g_asr_model) {
            transcribe_model_free(g_asr_model);
            g_asr_model = nullptr;
        }

        transcribe_model_load_params load_params{};
        transcribe_model_load_params_init(&load_params);
        load_params.backend = TRANSCRIBE_BACKEND_CPU;
        load_params.no_mmap = false;

        transcribe_status st = transcribe_model_load_file(model_path.c_str(), &load_params, &g_asr_model);
        if (st != TRANSCRIBE_OK || !g_asr_model) {
            LOGE("Failed to load ASR model: %s", transcribe_status_string(st));
            return JNI_FALSE;
        }

        transcribe_session_params sess_params{};
        transcribe_session_params_init(&sess_params);
        g_asr_threads = std::clamp(static_cast<int>(threads), 1, MAX_THREADS);
        sess_params.n_threads = g_asr_threads;

        st = transcribe_session_init(g_asr_model, &sess_params, &g_asr_session);
        if (st != TRANSCRIBE_OK || !g_asr_session) {
            LOGE("Failed to init ASR session: %s", transcribe_status_string(st));
            transcribe_model_free(g_asr_model);
            g_asr_model = nullptr;
            return JNI_FALSE;
        }
        transcribe_set_abort_callback(g_asr_session, asr_abort_callback, nullptr);

        LOGI("Loaded ASR model (arch=%s, threads=%d)",
             transcribe_model_arch_string(g_asr_model),
             g_asr_threads);
        return JNI_TRUE;
    } catch (const std::exception& e) {
        LOGE("nativeInitModel exception: %s", e.what());
        return JNI_FALSE;
    } catch (...) {
        LOGE("nativeInitModel unknown exception");
        return JNI_FALSE;
    }
}

JNIEXPORT void JNICALL
Java_io_github_fukahi_transcribe2mobilejp_nativebridge_TranscribeBridge_nativeReleaseModel(
        JNIEnv* /*env*/, jobject /*thiz*/) {
    std::lock_guard<std::mutex> lock(g_asr_mutex);
    if (g_asr_session) {
        transcribe_session_free(g_asr_session);
        g_asr_session = nullptr;
    }
    if (g_asr_model) {
        transcribe_model_free(g_asr_model);
        g_asr_model = nullptr;
    }
}

JNIEXPORT void JNICALL
Java_io_github_fukahi_transcribe2mobilejp_nativebridge_TranscribeBridge_nativeCancelTranscribe(
        JNIEnv* /*env*/, jobject /*thiz*/) {
    g_asr_abort.store(true, std::memory_order_relaxed);
}

JNIEXPORT jstring JNICALL
Java_io_github_fukahi_transcribe2mobilejp_nativebridge_TranscribeBridge_nativeTranscribe(
        JNIEnv* env, jobject /*thiz*/,
        jfloatArray jPcm, jstring jLang, jboolean cleanStyle, jboolean withWords) {
    if (!jPcm) {
        return utf8_to_jstring(env, error_json("PCM array is null"));
    }

    try {
        jsize n_samples = env->GetArrayLength(jPcm);
        if (env->ExceptionCheck()) return nullptr;
        if (n_samples <= 0) {
            return utf8_to_jstring(
                env,
                "{\"ok\":true,\"text\":\"\",\"language\":\"\",\"melMs\":0,\"encodeMs\":0,\"decodeMs\":0,\"words\":[]}");
        }
        if (n_samples > MAX_PCM_SAMPLES) {
            return utf8_to_jstring(env, error_json("Audio exceeds maximum supported length"));
        }

        std::vector<float> pcm(static_cast<size_t>(n_samples));
        env->GetFloatArrayRegion(jPcm, 0, n_samples, pcm.data());
        if (env->ExceptionCheck()) return nullptr;

        std::string lang_str;
        if (jLang) {
            const char* l = env->GetStringUTFChars(jLang, nullptr);
            if (env->ExceptionCheck()) return nullptr;
            if (l) {
                lang_str = l;
                env->ReleaseStringUTFChars(jLang, l);
            }
        }

        std::lock_guard<std::mutex> lock(g_asr_mutex);
        if (!g_asr_session) {
            return utf8_to_jstring(env, error_json("ASR model is not loaded"));
        }
        g_asr_abort.store(false, std::memory_order_relaxed);

        transcribe_run_params params{};
        transcribe_run_params_init(&params);
        if (!lang_str.empty() && lang_str != "auto") {
            params.language = lang_str.c_str();
        } else {
            params.language = nullptr;
        }
        params.timestamps = withWords ? TRANSCRIBE_TIMESTAMPS_WORD : TRANSCRIBE_TIMESTAMPS_NONE;
        params.transcript_style = cleanStyle
            ? TRANSCRIBE_TRANSCRIPT_STYLE_CLEAN
            : TRANSCRIBE_TRANSCRIPT_STYLE_VERBATIM;

        transcribe_status st = transcribe_run(
            g_asr_session, pcm.data(), static_cast<int>(pcm.size()), &params);
        if (st != TRANSCRIBE_OK) {
            std::string err = std::string("transcribe_run failed: ") + transcribe_status_string(st);
            LOGE("%s", err.c_str());
            return utf8_to_jstring(env, error_json(err));
        }

        const char* text = transcribe_full_text(g_asr_session);
        const char* detected_lang = transcribe_detected_language(g_asr_session);

        transcribe_timings timings{};
        transcribe_timings_init(&timings);
        transcribe_get_timings(g_asr_session, &timings);

        std::ostringstream oss;
        oss << "{\"ok\":true"
            << ",\"text\":\"" << json_escape(text ? text : "") << "\""
            << ",\"language\":\"" << json_escape(detected_lang ? detected_lang : lang_str.c_str()) << "\""
            << ",\"melMs\":" << finite_or_zero(timings.mel_ms)
            << ",\"encodeMs\":" << finite_or_zero(timings.encode_ms)
            << ",\"decodeMs\":" << finite_or_zero(timings.decode_ms)
            << ",\"words\":[";

        if (withWords) {
            int n_words = transcribe_n_words(g_asr_session);
            bool first = true;
            for (int i = 0; i < n_words; ++i) {
                transcribe_word w{};
                transcribe_word_init(&w);
                if (transcribe_get_word(g_asr_session, i, &w) == TRANSCRIBE_OK && w.text) {
                    if (!first) oss << ",";
                    first = false;
                    oss << "{\"t\":\"" << json_escape(w.text) << "\""
                        << ",\"s\":" << finite_or_zero(w.t0_ms)
                        << ",\"e\":" << finite_or_zero(w.t1_ms) << "}";
                }
            }
        }
        oss << "]}";

        return utf8_to_jstring(env, oss.str());
    } catch (const std::exception& e) {
        return utf8_to_jstring(env, error_json(e.what()));
    } catch (...) {
        return utf8_to_jstring(env, error_json("Native transcription error"));
    }
}

JNIEXPORT jboolean JNICALL
Java_io_github_fukahi_transcribe2mobilejp_nativebridge_TranscribeBridge_nativeInitVad(
        JNIEnv* env, jobject /*thiz*/, jstring jPath) {
    if (!jPath) return JNI_FALSE;
    try {
        const char* path = env->GetStringUTFChars(jPath, nullptr);
        if (!path || env->ExceptionCheck()) return JNI_FALSE;
        std::string vad_path(path);
        env->ReleaseStringUTFChars(jPath, path);

        std::lock_guard<std::mutex> lock(g_vad_mutex);
        if (g_vad_session) {
            transcribe_vad_session_free(g_vad_session);
            g_vad_session = nullptr;
        }
        if (g_vad_model) {
            transcribe_model_free(g_vad_model);
            g_vad_model = nullptr;
        }

        transcribe_model_load_params load_params{};
        transcribe_model_load_params_init(&load_params);
        load_params.backend = TRANSCRIBE_BACKEND_CPU;

        transcribe_status st = transcribe_model_load_file(vad_path.c_str(), &load_params, &g_vad_model);
        if (st != TRANSCRIBE_OK || !g_vad_model) {
            LOGE("Failed to load VAD model: %s", transcribe_status_string(st));
            return JNI_FALSE;
        }

        transcribe_vad_session_params sp{};
        transcribe_vad_session_params_init(&sp);
        sp.n_threads = 2;

        st = transcribe_vad_session_init(g_vad_model, &sp, &g_vad_session);
        if (st != TRANSCRIBE_OK || !g_vad_session) {
            LOGE("Failed to init VAD session: %s", transcribe_status_string(st));
            transcribe_model_free(g_vad_model);
            g_vad_model = nullptr;
            return JNI_FALSE;
        }

        LOGI("Loaded Silero VAD model");
        return JNI_TRUE;
    } catch (...) {
        return JNI_FALSE;
    }
}

JNIEXPORT void JNICALL
Java_io_github_fukahi_transcribe2mobilejp_nativebridge_TranscribeBridge_nativeReleaseVad(
        JNIEnv* /*env*/, jobject /*thiz*/) {
    std::lock_guard<std::mutex> lock(g_vad_mutex);
    if (g_vad_session) {
        transcribe_vad_session_free(g_vad_session);
        g_vad_session = nullptr;
    }
    if (g_vad_model) {
        transcribe_model_free(g_vad_model);
        g_vad_model = nullptr;
    }
}

JNIEXPORT void JNICALL
Java_io_github_fukahi_transcribe2mobilejp_nativebridge_TranscribeBridge_nativeVadReset(
        JNIEnv* /*env*/, jobject /*thiz*/) {
    std::lock_guard<std::mutex> lock(g_vad_mutex);
    if (g_vad_session) {
        transcribe_vad_stream_reset(g_vad_session);
    }
}

JNIEXPORT jfloat JNICALL
Java_io_github_fukahi_transcribe2mobilejp_nativebridge_TranscribeBridge_nativeVadFeed(
        JNIEnv* env, jobject /*thiz*/, jfloatArray jPcm) {
    if (!jPcm) return 0.0f;
    try {
        jsize n = env->GetArrayLength(jPcm);
        if (env->ExceptionCheck() || n <= 0 || n > MAX_PCM_SAMPLES) return 0.0f;

        std::vector<float> pcm(static_cast<size_t>(n));
        env->GetFloatArrayRegion(jPcm, 0, n, pcm.data());
        if (env->ExceptionCheck()) return -1.0f;

        std::lock_guard<std::mutex> lock(g_vad_mutex);
        if (!g_vad_session) return -1.0f;

        transcribe_status st = transcribe_vad_stream_feed(g_vad_session, pcm.data(), static_cast<int>(n));
        if (st != TRANSCRIBE_OK) return -1.0f;

        transcribe_vad_result res{};
        transcribe_vad_result_init(&res);
        if (transcribe_vad_get_result(g_vad_session, &res) != TRANSCRIBE_OK || res.n_probs <= 0) {
            return 0.0f;
        }

        const float* probs = transcribe_vad_probs(g_vad_session);
        if (!probs) return 0.0f;

        float max_p = 0.0f;
        for (int i = 0; i < res.n_probs; ++i) {
            if (probs[i] > max_p) max_p = probs[i];
        }
        return max_p;
    } catch (...) {
        return -1.0f;
    }
}

JNIEXPORT jintArray JNICALL
Java_io_github_fukahi_transcribe2mobilejp_nativebridge_TranscribeBridge_nativeVadSegments(
        JNIEnv* env, jobject /*thiz*/, jfloatArray jPcm) {
    if (!jPcm) return env->NewIntArray(0);
    try {
        jsize n = env->GetArrayLength(jPcm);
        if (env->ExceptionCheck()) return nullptr;
        if (n <= 0 || n > MAX_PCM_SAMPLES) return env->NewIntArray(0);

        std::vector<float> pcm(static_cast<size_t>(n));
        env->GetFloatArrayRegion(jPcm, 0, n, pcm.data());
        if (env->ExceptionCheck()) return nullptr;

        std::lock_guard<std::mutex> lock(g_vad_mutex);
        if (!g_vad_session) return env->NewIntArray(0);

        transcribe_vad_params vp{};
        transcribe_vad_params_init(&vp);
        vp.threshold = 0.45;
        vp.min_speech_ms = 200;
        vp.min_silence_ms = 250;

        if (transcribe_vad_run(g_vad_session, pcm.data(), static_cast<int>(n), &vp) != TRANSCRIBE_OK) {
            return env->NewIntArray(0);
        }

        transcribe_vad_result res{};
        transcribe_vad_result_init(&res);
        if (transcribe_vad_get_result(g_vad_session, &res) != TRANSCRIBE_OK || res.n_segments <= 0) {
            return env->NewIntArray(0);
        }

        int32_t count = std::min(res.n_segments, MAX_VAD_SEGMENTS);
        std::vector<jint> flat;
        flat.reserve(static_cast<size_t>(count) * 2);
        for (int32_t i = 0; i < count; ++i) {
            transcribe_vad_segment seg{};
            transcribe_vad_segment_init(&seg);
            if (transcribe_vad_get_segment(g_vad_session, i, &seg) == TRANSCRIBE_OK) {
                int64_t s = std::clamp<int64_t>(seg.start_sample, 0, n);
                int64_t e = std::clamp<int64_t>(seg.end_sample, s, n);
                flat.push_back(static_cast<jint>(s));
                flat.push_back(static_cast<jint>(e));
            }
        }

        if (flat.size() > static_cast<size_t>(std::numeric_limits<jsize>::max())) {
            return env->NewIntArray(0);
        }
        jintArray out = env->NewIntArray(static_cast<jsize>(flat.size()));
        if (out && !flat.empty()) {
            env->SetIntArrayRegion(out, 0, static_cast<jsize>(flat.size()), flat.data());
        }
        return out;
    } catch (...) {
        return env->NewIntArray(0);
    }
}

} // extern "C"
