// nckik-audio.exe — Nckik's music WASAPI Exclusive 轻量原生音频子进程
// 职责：枚举音频渲染端点、本地音频无损/有损解码（WAV 直解 + Media Foundation）、
//       WASAPI Exclusive（事件驱动优先 + 定时模式回退）自适应采样率/位深直通、
//       软件高精度音量缩放、精确播放时钟与热插拔安全停播。

#include <windows.h>
#include <shellapi.h>
#pragma comment(lib, "shell32.lib")
#include <mmdeviceapi.h>
#include <audioclient.h>
#include <functiondiscoverykeys_devpkey.h>
#include <avrt.h>
#include <mfapi.h>
#include <mfidl.h>
#include <mfreadwrite.h>
#include <mferror.h>
#include <propvarutil.h>
#include <ks.h>
#include <ksmedia.h>

#include <algorithm>
#include <atomic>
#include <cctype>
#include <cmath>
#include <condition_variable>
#include <cstdint>
#include <cstdio>
#include <cwchar>
#include <cstdlib>
#include <cstring>
#include <fcntl.h>
#include <io.h>
#include <map>
#include <memory>
#include <mutex>
#include <sstream>
#include <string>
#include <string_view>
#include <thread>
#include <vector>

#ifndef AUDCLNT_E_BUFFER_SIZE_NOT_ALIGNED
#define AUDCLNT_E_BUFFER_SIZE_NOT_ALIGNED ((HRESULT)0x88890019)
#endif
#ifndef AUDCLNT_E_DEVICE_IN_USE
#define AUDCLNT_E_DEVICE_IN_USE ((HRESULT)0x8889000A)
#endif
#ifndef AUDCLNT_E_DEVICE_INVALIDATED
#define AUDCLNT_E_DEVICE_INVALIDATED ((HRESULT)0x88890004)
#endif
static std::mutex g_outMtx;

static std::string wideToUtf8(const wchar_t* w, int len = -1) {
  if (!w || (len == 0)) return {};
  int need = WideCharToMultiByte(CP_UTF8, 0, w, len, nullptr, 0, nullptr, nullptr);
  if (need <= 0) return {};
  std::string s(need, '\0');
  WideCharToMultiByte(CP_UTF8, 0, w, len, s.data(), need, nullptr, nullptr);
  if (len < 0 && !s.empty() && s.back() == '\0') s.pop_back();
  return s;
}

static std::wstring utf8ToWide(const std::string& s) {
  if (s.empty()) return {};
  int need = MultiByteToWideChar(CP_UTF8, 0, s.data(), (int)s.size(), nullptr, 0);
  if (need <= 0) return {};
  std::wstring w(need, L'\0');
  MultiByteToWideChar(CP_UTF8, 0, s.data(), (int)s.size(), w.data(), need);
  return w;
}

static std::string jsonEscape(const std::string& s) {
  std::string out;
  out.reserve(s.size() + 8);
  for (unsigned char c : s) {
    switch (c) {
      case '"': out += "\\\""; break;
      case '\\': out += "\\\\"; break;
      case '\b': out += "\\b"; break;
      case '\f': out += "\\f"; break;
      case '\n': out += "\\n"; break;
      case '\r': out += "\\r"; break;
      case '\t': out += "\\t"; break;
      default:
        if (c < 0x20) {
          char buf[8];
          std::snprintf(buf, sizeof(buf), "\\u%04x", (unsigned)c);
          out += buf;
        } else {
          out.push_back((char)c);
        }
    }
  }
  return out;
}

static void writeStdout(std::string_view text) {
  std::fwrite(text.data(), 1, text.size(), stdout);
}

static void emitLine(std::string_view line) {
  std::lock_guard<std::mutex> lk(g_outMtx);
  writeStdout(line);
  std::fputc('\n', stdout);
  std::fflush(stdout);
}

static std::string toLowerAscii(std::string s) {
  for (char& ch : s) ch = (char)std::tolower((unsigned char)ch);
  return s;
}

static bool containsIgnoreCase(const std::string& hay, const char* needle) {
  return toLowerAscii(hay).find(toLowerAscii(needle)) != std::string::npos;
}

/* ---------------- 极简安全 JSON 解析器（仅覆盖命令行对象） ---------------- */
struct JVal {
  enum Type { Null, Bool, Num, Str, Obj, Arr } type = Null;
  bool b = false;
  double num = 0.0;
  std::string str;
  std::map<std::string, JVal> obj;
  std::vector<JVal> arr;

  const JVal* get(const char* k) const {
    if (type != Obj) return nullptr;
    auto it = obj.find(k);
    return it == obj.end() ? nullptr : &it->second;
  }
  std::string getStr(const char* k, const std::string& fb = "") const {
    const JVal* v = get(k);
    return (v && v->type == Str) ? v->str : fb;
  }
  double getNum(const char* k, double fb = 0.0) const {
    const JVal* v = get(k);
    return (v && v->type == Num) ? v->num : fb;
  }
  int64_t getInt(const char* k, int64_t fb = 0) const {
    const JVal* v = get(k);
    return (v && v->type == Num) ? (int64_t)v->num : fb;
  }
  bool getBool(const char* k, bool fb = false) const {
    const JVal* v = get(k);
    return (v && v->type == Bool) ? v->b : fb;
  }
};

class JParser {
  const std::string& src_;
  size_t pos_ = 0;

  void skipWs() {
    while (pos_ < src_.size() && (unsigned char)src_[pos_] <= ' ') pos_++;
  }
  static void appendUtf8(std::string& out, uint32_t cp) {
    if (cp <= 0x7F) {
      out.push_back((char)cp);
    } else if (cp <= 0x7FF) {
      out.push_back((char)(0xC0 | (cp >> 6)));
      out.push_back((char)(0x80 | (cp & 0x3F)));
    } else if (cp <= 0xFFFF) {
      out.push_back((char)(0xE0 | (cp >> 12)));
      out.push_back((char)(0x80 | ((cp >> 6) & 0x3F)));
      out.push_back((char)(0x80 | (cp & 0x3F)));
    } else {
      out.push_back((char)(0xF0 | (cp >> 18)));
      out.push_back((char)(0x80 | ((cp >> 12) & 0x3F)));
      out.push_back((char)(0x80 | ((cp >> 6) & 0x3F)));
      out.push_back((char)(0x80 | (cp & 0x3F)));
    }
  }
  bool parseHex4(uint32_t& val) {
    if (pos_ + 4 > src_.size()) return false;
    val = 0;
    for (int i = 0; i < 4; i++) {
      char c = src_[pos_++];
      val <<= 4;
      if (c >= '0' && c <= '9') val |= (uint32_t)(c - '0');
      else if (c >= 'a' && c <= 'f') val |= (uint32_t)(c - 'a' + 10);
      else if (c >= 'A' && c <= 'F') val |= (uint32_t)(c - 'A' + 10);
      else return false;
    }
    return true;
  }
  bool parseStr(std::string& out) {
    if (pos_ >= src_.size() || src_[pos_] != '"') return false;
    pos_++;
    out.clear();
    while (pos_ < src_.size()) {
      char c = src_[pos_++];
      if (c == '"') return true;
      if (c == '\\') {
        if (pos_ >= src_.size()) return false;
        char e = src_[pos_++];
        switch (e) {
          case '"': out.push_back('"'); break;
          case '\\': out.push_back('\\'); break;
          case '/': out.push_back('/'); break;
          case 'b': out.push_back('\b'); break;
          case 'f': out.push_back('\f'); break;
          case 'n': out.push_back('\n'); break;
          case 'r': out.push_back('\r'); break;
          case 't': out.push_back('\t'); break;
          case 'u': {
            uint32_t cp = 0;
            if (!parseHex4(cp)) return false;
            if (cp >= 0xD800 && cp <= 0xDBFF && pos_ + 2 <= src_.size() && src_[pos_] == '\\' && src_[pos_ + 1] == 'u') {
              pos_ += 2;
              uint32_t lo = 0;
              if (parseHex4(lo) && lo >= 0xDC00 && lo <= 0xDFFF) {
                cp = 0x10000 + (((cp - 0xD800) << 10) | (lo - 0xDC00));
              }
            }
            appendUtf8(out, cp);
            break;
          }
          default: out.push_back(e); break;
        }
      } else {
        out.push_back(c);
      }
    }
    return false;
  }

public:
  explicit JParser(const std::string& s) : src_(s) {}

  bool parseValue(JVal& out, int depth = 0) {
    if (depth > 16) return false;
    skipWs();
    if (pos_ >= src_.size()) return false;
    char c = src_[pos_];
    if (c == '"') {
      out = JVal{};
      out.type = JVal::Str;
      return parseStr(out.str);
    }
    if (c == '[') {
      pos_++;
      out = JVal{};
      out.type = JVal::Arr;
      skipWs();
      if (pos_ < src_.size() && src_[pos_] == ']') { pos_++; return true; }
      while (pos_ < src_.size()) {
        if (!parseValue(out.arr.emplace_back(), depth + 1)) return false;
        skipWs();
        if (pos_ >= src_.size()) return false;
        if (src_[pos_] == ']') { pos_++; return true; }
        if (src_[pos_++] != ',') return false;
      }
      return false;
    }
    if (c == '{') {
      pos_++;
      out = JVal{};
      out.type = JVal::Obj;
      skipWs();
      if (pos_ < src_.size() && src_[pos_] == '}') { pos_++; return true; }
      while (pos_ < src_.size()) {
        skipWs();
        std::string key;
        if (!parseStr(key)) return false;
        skipWs();
        if (pos_ >= src_.size() || src_[pos_] != ':') return false;
        pos_++;
        JVal val;
        if (!parseValue(val, depth + 1)) return false;
        out.obj.emplace(std::move(key), std::move(val));
        skipWs();
        if (pos_ >= src_.size()) return false;
        if (src_[pos_] == '}') { pos_++; return true; }
        if (src_[pos_] != ',') return false;
        pos_++;
      }
      return false;
    }
    if (c == 't' && src_.compare(pos_, 4, "true") == 0) {
      pos_ += 4;
      out = JVal{};
      out.type = JVal::Bool;
      out.b = true;
      return true;
    }
    if (c == 'f' && src_.compare(pos_, 5, "false") == 0) {
      pos_ += 5;
      out = JVal{};
      out.type = JVal::Bool;
      out.b = false;
      return true;
    }
    if (c == 'n' && src_.compare(pos_, 4, "null") == 0) {
      pos_ += 4;
      out = JVal{};
      out.type = JVal::Null;
      return true;
    }
    if (c == '-' || (c >= '0' && c <= '9')) {
      const char* start = src_.c_str() + pos_;
      char* end = nullptr;
      double d = std::strtod(start, &end);
      if (end == start) return false;
      pos_ = (size_t)(end - src_.c_str());
      out = JVal{};
      out.type = JVal::Num;
      out.num = d;
      return true;
    }
    return false;
  }
};

/* ---------------- COM 简单智能指针 ---------------- */
template <typename T>
struct ComPtr {
  T* p = nullptr;
  ComPtr() = default;
  ~ComPtr() { reset(); }
  ComPtr(const ComPtr&) = delete;
  ComPtr& operator=(const ComPtr&) = delete;
  ComPtr(ComPtr&& o) noexcept : p(o.p) { o.p = nullptr; }
  ComPtr& operator=(ComPtr&& o) noexcept {
    if (this != &o) { reset(); p = o.p; o.p = nullptr; }
    return *this;
  }
  void reset(T* np = nullptr) {
    if (p) p->Release();
    p = np;
  }
  T** put() { reset(); return &p; }
  T* operator->() const { return p; }
  explicit operator bool() const { return p != nullptr; }
};

/* ---------------- 本地解码器抽象 ---------------- */
struct SourceFormat {
  uint32_t sampleRate = 44100;
  uint16_t channels = 2;
  uint16_t bitsPerSample = 16;
  bool isFloat = false;
  bool isLossy = false;
  bool isClipped = false;
  double duration = 0.0;
};

class AudioDecoder {
public:
  virtual ~AudioDecoder() = default;
  virtual const SourceFormat& format() const = 0;
  virtual bool readFrames(uint32_t maxFrames, std::vector<uint8_t>& outBytes, uint32_t& outFrames, bool& eof) = 0;
  virtual bool seek(double sec, double& actualSec) = 0;
};

class ClippedDecoder final : public AudioDecoder {
  std::unique_ptr<AudioDecoder> inner_;
  SourceFormat fmt_;
  double startSec_ = 0.0;
  uint64_t startFrame_ = 0;
  uint64_t endFrame_ = 0;
  uint64_t frame_ = 0;

  uint64_t frameAt(double sec) const {
    return (uint64_t)std::llround(sec * fmt_.sampleRate);
  }

public:
  explicit ClippedDecoder(std::unique_ptr<AudioDecoder> inner)
      : inner_(std::move(inner)), fmt_(inner_->format()) {}

  bool initialize(double startSec, double endSec) {
    startSec = std::max(0.0, startSec);
    const double sourceDuration = fmt_.duration;
    if (endSec <= 0.0) endSec = sourceDuration;
    if (sourceDuration > 0.0) endSec = std::min(endSec, sourceDuration);
    if (!std::isfinite(startSec) || !std::isfinite(endSec) || endSec <= startSec || !fmt_.sampleRate
        || endSec * fmt_.sampleRate >= (double)INT64_MAX) return false;
    startSec_ = startSec;
    startFrame_ = frameAt(startSec);
    endFrame_ = frameAt(endSec);
    if (endFrame_ <= startFrame_) return false;
    fmt_.duration = endSec - startSec;
    fmt_.isClipped = true;
    double actualSec = 0.0;
    return seek(0.0, actualSec);
  }

  const SourceFormat& format() const override { return fmt_; }

  bool readFrames(uint32_t maxFrames, std::vector<uint8_t>& outBytes, uint32_t& outFrames, bool& eof) override {
    const uint64_t remaining = endFrame_ - frame_;
    if (!remaining || !maxFrames) {
      outBytes.clear();
      outFrames = 0;
      eof = !remaining;
      return true;
    }
    if (!inner_->readFrames((uint32_t)std::min<uint64_t>(remaining, maxFrames), outBytes, outFrames, eof)) return false;
    frame_ += outFrames;
    eof = eof || frame_ == endFrame_;
    return true;
  }

  bool seek(double relSec, double& actualSec) override {
    if (!std::isfinite(relSec)) return false;
    const double target = startSec_ + std::clamp(relSec, 0.0, fmt_.duration);
    const uint64_t targetFrame = std::clamp(frameAt(target), startFrame_, endFrame_);
    if (targetFrame == endFrame_) {
      frame_ = endFrame_;
      actualSec = fmt_.duration;
      return true;
    }
    double innerActual = 0.0;
    if (!inner_->seek(target, innerActual)) return false;
    if (frameAt(innerActual) > targetFrame) {
      // 系统解码器若落在目标之后，先定位到前一段再丢弃预滚帧。
      if (!inner_->seek(std::max(0.0, target - 1.0), innerActual) || frameAt(innerActual) > targetFrame) return false;
    }
    uint64_t frame = frameAt(innerActual);
    std::vector<uint8_t> discarded;
    while (frame < targetFrame) {
      uint32_t frames = 0;
      bool eof = false;
      const auto chunk = (uint32_t)std::min<uint64_t>(targetFrame - frame, 4096);
      if (!inner_->readFrames(chunk, discarded, frames, eof) || !frames) return false;
      frame += frames;
    }
    frame_ = frame;
    actualSec = std::max(0.0, (double)frame_ / fmt_.sampleRate - startSec_);
    return true;
  }
};

/* --- 1) 内置无损 WAV 直解器（16/24/32-bit PCM & 32/64-bit IEEE Float） --- */
class WavDecoder final : public AudioDecoder {
  FILE* fp_ = nullptr;
  SourceFormat fmt_{};
  uint64_t dataOffset_ = 0;
  uint64_t dataSize_ = 0;
  uint64_t readOffset_ = 0;
  uint32_t blockAlign_ = 0;
  bool is64Float_ = false;
  std::vector<double> float64Scratch_;

  static uint16_t rd16(const uint8_t* p) { return (uint16_t)p[0] | ((uint16_t)p[1] << 8); }
  static uint32_t rd32(const uint8_t* p) {
    return (uint32_t)p[0] | ((uint32_t)p[1] << 8) | ((uint32_t)p[2] << 16) | ((uint32_t)p[3] << 24);
  }

public:
  ~WavDecoder() override {
    if (fp_) std::fclose(fp_);
  }

  bool open(const std::wstring& wpath) {
    fp_ = _wfopen(wpath.c_str(), L"rb");
    if (!fp_) return false;
    uint8_t riff[12]{};
    if (std::fread(riff, 1, 12, fp_) != 12) return false;
    if (std::memcmp(riff, "RIFF", 4) != 0 || std::memcmp(riff + 8, "WAVE", 4) != 0) return false;

    bool gotFmt = false, gotData = false;
    uint16_t audioTag = 0;
    uint16_t validBits = 0;

    while (!gotFmt || !gotData) {
      uint8_t ch[8]{};
      if (std::fread(ch, 1, 8, fp_) != 8) break;
      uint32_t sz = rd32(ch + 4);
      uint64_t bodyPos = (uint64_t)_ftelli64(fp_);
      uint64_t nextPos = bodyPos + sz + (sz & 1u);

      if (std::memcmp(ch, "fmt ", 4) == 0 && sz >= 16) {
        std::vector<uint8_t> buf(sz);
        if (std::fread(buf.data(), 1, sz, fp_) != sz) return false;
        audioTag = rd16(buf.data());
        fmt_.channels = rd16(buf.data() + 2);
        fmt_.sampleRate = rd32(buf.data() + 4);
        blockAlign_ = rd16(buf.data() + 12);
        uint16_t bps = rd16(buf.data() + 14);
        if (audioTag == 0xFFFE && sz >= 40) {
          validBits = rd16(buf.data() + 18);
          uint32_t sub = rd32(buf.data() + 24);
          if (sub == 1) audioTag = 1;
          else if (sub == 3) audioTag = 3;
        }
        if ((audioTag != 1 && audioTag != 3) || fmt_.channels == 0 || fmt_.sampleRate == 0 || blockAlign_ == 0) {
          return false;
        }
        if (audioTag == 3 && bps == 64) {
          is64Float_ = true;
          fmt_.isFloat = true;
          fmt_.bitsPerSample = 32;
        } else {
          fmt_.isFloat = (audioTag == 3);
          fmt_.bitsPerSample = bps;
        }
        if (fmt_.bitsPerSample != 16 && fmt_.bitsPerSample != 24 && fmt_.bitsPerSample != 32) return false;
        if (blockAlign_ != (uint32_t)fmt_.channels * (bps / 8)) return false;
        gotFmt = true;
      } else if (std::memcmp(ch, "data", 4) == 0) {
        dataOffset_ = bodyPos;
        dataSize_ = sz;
        gotData = true;
      }
      if (_fseeki64(fp_, (long long)nextPos, SEEK_SET) != 0) break;
    }

    if (!gotFmt || !gotData) return false;
    uint64_t totalFrames = dataSize_ / blockAlign_;
    fmt_.duration = fmt_.sampleRate ? (double)totalFrames / (double)fmt_.sampleRate : 0.0;
    fmt_.isLossy = false;
    readOffset_ = 0;
    _fseeki64(fp_, (long long)dataOffset_, SEEK_SET);
    return true;
  }

  const SourceFormat& format() const override { return fmt_; }

  bool readFrames(uint32_t maxFrames, std::vector<uint8_t>& outBytes, uint32_t& outFrames, bool& eof) override {
    outFrames = 0;
    if (readOffset_ >= dataSize_) {
      eof = true;
      outBytes.clear();
      return true;
    }
    uint64_t remainBytes = dataSize_ - readOffset_;
    uint64_t wantBytes = (uint64_t)maxFrames * blockAlign_;
    uint64_t toRead = std::min(remainBytes, wantBytes);
    toRead -= (toRead % blockAlign_);
    if (toRead == 0) {
      eof = true;
      outBytes.clear();
      return true;
    }
    if (!is64Float_) {
      outBytes.resize((size_t)toRead);
      size_t got = std::fread(outBytes.data(), 1, (size_t)toRead, fp_);
      got -= (got % blockAlign_);
      outBytes.resize(got);
      readOffset_ += got;
      outFrames = (uint32_t)(got / blockAlign_);
      eof = (readOffset_ >= dataSize_);
      return true;
    }
    float64Scratch_.resize((size_t)(toRead / 8));
    size_t got = std::fread(float64Scratch_.data(), 1, (size_t)toRead, fp_);
    got -= (got % blockAlign_);
    uint32_t frames = (uint32_t)(got / blockAlign_);
    size_t samples = (size_t)frames * fmt_.channels;
    outBytes.resize(samples * 4);
    float* dst = reinterpret_cast<float*>(outBytes.data());
    for (size_t i = 0; i < samples; i++) dst[i] = (float)float64Scratch_[i];
    readOffset_ += got;
    outFrames = frames;
    eof = (readOffset_ >= dataSize_);
    return true;
  }

  bool seek(double sec, double& actualSec) override {
    if (!fp_ || blockAlign_ == 0) return false;
    if (sec < 0.0) sec = 0.0;
    uint64_t frame = (uint64_t)std::llround(sec * (double)fmt_.sampleRate);
    uint64_t byteOff = frame * blockAlign_;
    if (byteOff > dataSize_) {
      byteOff = dataSize_ - (dataSize_ % blockAlign_);
      frame = byteOff / blockAlign_;
    }
    if (_fseeki64(fp_, (long long)(dataOffset_ + byteOff), SEEK_SET) != 0) return false;
    readOffset_ = byteOff;
    actualSec = fmt_.sampleRate ? (double)frame / (double)fmt_.sampleRate : 0.0;
    return true;
  }
};

/* --- 2) Windows Media Foundation 解码器（FLAC / ALAC / M4A / MP3 / AAC / WMA） --- */
class MfDecoder final : public AudioDecoder {
  ComPtr<IMFSourceReader> reader_;
  SourceFormat fmt_{};
  uint32_t srcBlockAlign_ = 0;
  std::vector<uint8_t> leftover_;
  size_t leftoverPos_ = 0;

public:
  bool open(const std::wstring& wpath, const std::string& extLower, std::string& errMsg) {
    ComPtr<IMFAttributes> attrs;
    MFCreateAttributes(attrs.put(), 1);
    if (attrs) attrs->SetUINT32(MF_LOW_LATENCY, FALSE);

    HRESULT hr = MFCreateSourceReaderFromURL(wpath.c_str(), attrs.p, reader_.put());
    if (FAILED(hr) || !reader_) {
      errMsg = "无法解析该音频文件或缺少系统解码器";
      return false;
    }

    reader_->SetStreamSelection((DWORD)MF_SOURCE_READER_ALL_STREAMS, FALSE);
    hr = reader_->SetStreamSelection((DWORD)MF_SOURCE_READER_FIRST_AUDIO_STREAM, TRUE);
    if (FAILED(hr)) {
      errMsg = "文件中未包含可解码的音频流";
      return false;
    }

    ComPtr<IMFMediaType> nativeType;
    hr = reader_->GetNativeMediaType((DWORD)MF_SOURCE_READER_FIRST_AUDIO_STREAM, 0, nativeType.put());
    if (FAILED(hr) || !nativeType) {
      errMsg = "无法读取音频流原始格式";
      return false;
    }

    UINT32 rate = 0, ch = 0, bps = 0;
    nativeType->GetUINT32(MF_MT_AUDIO_SAMPLES_PER_SECOND, &rate);
    nativeType->GetUINT32(MF_MT_AUDIO_NUM_CHANNELS, &ch);
    nativeType->GetUINT32(MF_MT_AUDIO_BITS_PER_SAMPLE, &bps);
    if (rate == 0) rate = 44100;
    if (ch == 0) ch = 2;

    GUID subType = GUID_NULL;
    nativeType->GetGUID(MF_MT_SUBTYPE, &subType);

    // 精确识别有损/无损编码（覆盖在线流缺扩展名或 M4A 封装 AAC vs ALAC 的场景）
    static const GUID kSubFlac = { 0x0000F1AC, 0x0000, 0x0010, { 0x80, 0x00, 0x00, 0xAA, 0x00, 0x38, 0x9B, 0x71 } };
    static const GUID kSubAlac = { 0x63616C61, 0x0000, 0x0010, { 0x80, 0x00, 0x00, 0xAA, 0x00, 0x38, 0x9B, 0x71 } };
    bool isKnownLosslessSub = (subType == MFAudioFormat_PCM) || (subType == MFAudioFormat_Float) ||
                              (subType == kSubFlac) || (subType == kSubAlac);
    bool isKnownLossySub = (subType == MFAudioFormat_MP3) || (subType == MFAudioFormat_AAC) ||
                           (subType == MFAudioFormat_MPEG) || (subType == MFAudioFormat_WMAudioV8) ||
                           (subType == MFAudioFormat_WMAudioV9) || (subType == MFAudioFormat_Opus);
    bool isLossyExt = (extLower == ".mp3" || extLower == ".aac" || extLower == ".ogg" ||
                       extLower == ".opus" || extLower == ".wma" || extLower == ".m4s");
    bool isLossy = isKnownLossySub ? true : (isKnownLosslessSub ? false : (isLossyExt || extLower == ".m4a" || extLower == ".mp4"));
    bool preferFloat = isLossy || (subType == MFAudioFormat_Float) || (bps == 0);

    ComPtr<IMFMediaType> outType;
    MFCreateMediaType(outType.put());
    outType->SetGUID(MF_MT_MAJOR_TYPE, MFMediaType_Audio);
    outType->SetUINT32(MF_MT_AUDIO_SAMPLES_PER_SECOND, rate);
    outType->SetUINT32(MF_MT_AUDIO_NUM_CHANNELS, ch);

    if (preferFloat) {
      outType->SetGUID(MF_MT_SUBTYPE, MFAudioFormat_Float);
      outType->SetUINT32(MF_MT_AUDIO_BITS_PER_SAMPLE, 32);
      hr = reader_->SetCurrentMediaType((DWORD)MF_SOURCE_READER_FIRST_AUDIO_STREAM, nullptr, outType.p);
      if (FAILED(hr)) {
        outType->SetGUID(MF_MT_SUBTYPE, MFAudioFormat_PCM);
        outType->SetUINT32(MF_MT_AUDIO_BITS_PER_SAMPLE, 16);
        hr = reader_->SetCurrentMediaType((DWORD)MF_SOURCE_READER_FIRST_AUDIO_STREAM, nullptr, outType.p);
      }
    } else {
      UINT32 targetBps = (bps == 24 || bps == 32) ? bps : 16;
      outType->SetGUID(MF_MT_SUBTYPE, MFAudioFormat_PCM);
      outType->SetUINT32(MF_MT_AUDIO_BITS_PER_SAMPLE, targetBps);
      hr = reader_->SetCurrentMediaType((DWORD)MF_SOURCE_READER_FIRST_AUDIO_STREAM, nullptr, outType.p);
      if (FAILED(hr) && targetBps == 24) {
        outType->SetUINT32(MF_MT_AUDIO_BITS_PER_SAMPLE, 32);
        hr = reader_->SetCurrentMediaType((DWORD)MF_SOURCE_READER_FIRST_AUDIO_STREAM, nullptr, outType.p);
      }
      if (FAILED(hr)) {
        outType->SetGUID(MF_MT_SUBTYPE, MFAudioFormat_Float);
        outType->SetUINT32(MF_MT_AUDIO_BITS_PER_SAMPLE, 32);
        hr = reader_->SetCurrentMediaType((DWORD)MF_SOURCE_READER_FIRST_AUDIO_STREAM, nullptr, outType.p);
      }
    }

    if (FAILED(hr)) {
      errMsg = "当前独占引擎暂不支持该编码格式";
      return false;
    }

    ComPtr<IMFMediaType> actualType;
    reader_->GetCurrentMediaType((DWORD)MF_SOURCE_READER_FIRST_AUDIO_STREAM, actualType.put());
    UINT32 aRate = rate, aCh = ch, aBps = 16;
    GUID aSub = MFAudioFormat_PCM;
    if (actualType) {
      actualType->GetUINT32(MF_MT_AUDIO_SAMPLES_PER_SECOND, &aRate);
      actualType->GetUINT32(MF_MT_AUDIO_NUM_CHANNELS, &aCh);
      actualType->GetUINT32(MF_MT_AUDIO_BITS_PER_SAMPLE, &aBps);
      actualType->GetGUID(MF_MT_SUBTYPE, &aSub);
    }

    fmt_.sampleRate = aRate ? aRate : rate;
    fmt_.channels = (uint16_t)(aCh ? aCh : ch);
    fmt_.bitsPerSample = (uint16_t)(aBps ? aBps : 16);
    fmt_.isFloat = (aSub == MFAudioFormat_Float);
    fmt_.isLossy = isLossy;
    srcBlockAlign_ = fmt_.channels * (fmt_.bitsPerSample / 8);

    PROPVARIANT var;
    PropVariantInit(&var);
    if (SUCCEEDED(reader_->GetPresentationAttribute((DWORD)MF_SOURCE_READER_MEDIASOURCE, MF_PD_DURATION, &var))) {
      if (var.vt == VT_UI8) fmt_.duration = (double)var.uhVal.QuadPart / 10000000.0;
      else if (var.vt == VT_I8) fmt_.duration = (double)var.hVal.QuadPart / 10000000.0;
    }
    PropVariantClear(&var);
    return srcBlockAlign_ > 0;
  }

  const SourceFormat& format() const override { return fmt_; }

  bool readFrames(uint32_t maxFrames, std::vector<uint8_t>& outBytes, uint32_t& outFrames, bool& eof) override {
    outBytes.clear();
    outFrames = 0;
    eof = false;
    const size_t wantBytes = (size_t)maxFrames * srcBlockAlign_;
    outBytes.reserve(wantBytes);

    while (outBytes.size() < wantBytes) {
      if (leftoverPos_ < leftover_.size()) {
        size_t take = std::min(wantBytes - outBytes.size(), leftover_.size() - leftoverPos_);
        outBytes.insert(outBytes.end(), leftover_.begin() + (ptrdiff_t)leftoverPos_,
                        leftover_.begin() + (ptrdiff_t)(leftoverPos_ + take));
        leftoverPos_ += take;
        if (leftoverPos_ >= leftover_.size()) {
          leftover_.clear();
          leftoverPos_ = 0;
        }
        continue;
      }

      DWORD streamIdx = 0, flags = 0;
      LONGLONG ts = 0;
      ComPtr<IMFSample> sample;
      HRESULT hr = reader_->ReadSample((DWORD)MF_SOURCE_READER_FIRST_AUDIO_STREAM, 0, &streamIdx, &flags, &ts, sample.put());
      if (FAILED(hr)) return false;
      if (flags & MF_SOURCE_READERF_ENDOFSTREAM) {
        eof = true;
        break;
      }
      if (!sample) continue;

      ComPtr<IMFMediaBuffer> buf;
      if (FAILED(sample->ConvertToContiguousBuffer(buf.put())) || !buf) continue;
      BYTE* data = nullptr;
      DWORD curLen = 0;
      if (SUCCEEDED(buf->Lock(&data, nullptr, &curLen)) && data && curLen > 0) {
        leftover_.assign(data, data + curLen);
        leftoverPos_ = 0;
        buf->Unlock();
      }
    }

    size_t aligned = outBytes.size() - (outBytes.size() % srcBlockAlign_);
    outBytes.resize(aligned);
    outFrames = (uint32_t)(aligned / srcBlockAlign_);
    return true;
  }

  bool seek(double sec, double& actualSec) override {
    if (!reader_) return false;
    if (sec < 0.0) sec = 0.0;
    leftover_.clear();
    leftoverPos_ = 0;
    PROPVARIANT var;
    PropVariantInit(&var);
    var.vt = VT_I8;
    var.hVal.QuadPart = (LONGLONG)std::llround(sec * 10000000.0);
    HRESULT hr = reader_->SetCurrentPosition(GUID_NULL, var);
    PropVariantClear(&var);
    if (FAILED(hr)) return false;
    if (sec <= 0.001) {
      actualSec = 0.0;
      return true;
    }

    // 读取并按采样点裁剪 MF seek pre-roll，校准真实位置避免 FLAC/MP3 歌词时间错位
    size_t skipRemaining = 0;
    bool skipCalibrated = false;
    actualSec = sec;
    for (int probe = 0; probe < 64; probe++) {
      DWORD streamIdx = 0, flags = 0;
      LONGLONG ts = -1;
      ComPtr<IMFSample> sample;
      hr = reader_->ReadSample((DWORD)MF_SOURCE_READER_FIRST_AUDIO_STREAM, 0, &streamIdx, &flags, &ts, sample.put());
      if (FAILED(hr) || (flags & MF_SOURCE_READERF_ENDOFSTREAM)) break;
      if (!sample) continue;
      ComPtr<IMFMediaBuffer> buf;
      if (FAILED(sample->ConvertToContiguousBuffer(buf.put())) || !buf) continue;
      BYTE* data = nullptr;
      DWORD curLen = 0;
      if (FAILED(buf->Lock(&data, nullptr, &curLen)) || !data || curLen == 0) {
        if (data) buf->Unlock();
        continue;
      }
      size_t aligned = (size_t)curLen - ((size_t)curLen % srcBlockAlign_);
      if (!skipCalibrated) {
        skipCalibrated = true;
        double sampleSec = (ts >= 0) ? ((double)ts / 10000000.0) : -1.0;
        if (sampleSec >= 0.0 && sec > sampleSec && (sec - sampleSec) < 20.0) {
          uint64_t skipFrames = (uint64_t)std::llround((sec - sampleSec) * (double)fmt_.sampleRate);
          skipRemaining = (size_t)skipFrames * srcBlockAlign_;
          actualSec = sec;
        } else if (sampleSec >= 0.0) {
          actualSec = sampleSec;
        }
      }
      if (skipRemaining >= aligned) {
        skipRemaining -= aligned;
        buf->Unlock();
        continue;
      }
      leftover_.assign(data + skipRemaining, data + aligned);
      leftoverPos_ = 0;
      skipRemaining = 0;
      buf->Unlock();
      break;
    }
    return true;
  }
};

/* ---------------- WASAPI 格式构造与样本转换 ---------------- */
struct HwFormat {
  WAVEFORMATEXTENSIBLE wfx{};
  uint32_t sampleRate = 44100;
  uint16_t channels = 2;
  uint16_t containerBits = 16;
  uint16_t validBits = 16;
  bool isFloat = false;
};

static DWORD defaultChannelMask(uint16_t ch) {
  switch (ch) {
    case 1: return SPEAKER_FRONT_CENTER;
    case 2: return SPEAKER_FRONT_LEFT | SPEAKER_FRONT_RIGHT;
    case 4: return SPEAKER_FRONT_LEFT | SPEAKER_FRONT_RIGHT | SPEAKER_BACK_LEFT | SPEAKER_BACK_RIGHT;
    case 6: return SPEAKER_FRONT_LEFT | SPEAKER_FRONT_RIGHT | SPEAKER_FRONT_CENTER | SPEAKER_LOW_FREQUENCY | SPEAKER_BACK_LEFT | SPEAKER_BACK_RIGHT;
    case 8: return SPEAKER_FRONT_LEFT | SPEAKER_FRONT_RIGHT | SPEAKER_FRONT_CENTER | SPEAKER_LOW_FREQUENCY | SPEAKER_BACK_LEFT | SPEAKER_BACK_RIGHT | SPEAKER_SIDE_LEFT | SPEAKER_SIDE_RIGHT;
    default: return 0;
  }
}

static HwFormat makeHwFormat(uint32_t rate, uint16_t ch, uint16_t containerBits, uint16_t validBits, bool isFloat) {
  HwFormat f;
  f.sampleRate = rate;
  f.channels = ch;
  f.containerBits = containerBits;
  f.validBits = validBits;
  f.isFloat = isFloat;

  WAVEFORMATEX& wf = f.wfx.Format;
  wf.wFormatTag = WAVE_FORMAT_EXTENSIBLE;
  wf.nChannels = ch;
  wf.nSamplesPerSec = rate;
  wf.wBitsPerSample = containerBits;
  wf.nBlockAlign = (WORD)(ch * (containerBits / 8));
  wf.nAvgBytesPerSec = rate * wf.nBlockAlign;
  wf.cbSize = sizeof(WAVEFORMATEXTENSIBLE) - sizeof(WAVEFORMATEX);

  f.wfx.Samples.wValidBitsPerSample = validBits;
  f.wfx.dwChannelMask = defaultChannelMask(ch);
  f.wfx.SubFormat = isFloat ? KSDATAFORMAT_SUBTYPE_IEEE_FLOAT : KSDATAFORMAT_SUBTYPE_PCM;
  return f;
}

constexpr size_t MAX_PEQ_BANDS = 20;
constexpr size_t MAX_PEQ_CHANNELS = 8;
constexpr double kPi = 3.14159265358979323846;

struct PeqBand {
  double type = 0, freq = 0, gain = 0, q = 0;
  double b0 = 1, b1 = 0, b2 = 0, a1 = 0, a2 = 0;

  bool effective(uint32_t rate) const {
    // 原始频率和归一化频率都必须低于采样率的 49.5%。
    return std::abs(gain) >= 1e-6 && (!rate || std::max(freq, 20.0) < rate * 0.495);
  }

  // 与 core/peq.js 的 computeBiquadCoeffs 保持一致，架式滤波器使用 Q。
  void compile(uint32_t rate) {
    freq = std::clamp(freq, 20.0, 20000.0);
    const double A = std::pow(10.0, gain / 40);
    const double w = 2 * kPi * freq / rate;
    const double c = std::cos(w), alpha = std::sin(w) / (2 * q);
    double a0;
    if (type == 0) {
      b0 = 1 + alpha * A;
      b1 = a1 = -2 * c;
      b2 = 1 - alpha * A;
      a0 = 1 + alpha / A;
      a2 = 1 - alpha / A;
    } else {
      const double t = 2 * std::sqrt(A) * alpha;
      const bool low = type == 1;
      const double p = A + 1, m = A - 1;
      const double x = p - m * c, y = p + m * c;
      b0 = A * ((low ? x : y) + t);
      b1 = low ? 2 * A * (m - p * c) : -2 * A * (m + p * c);
      b2 = A * ((low ? x : y) - t);
      a0 = (low ? y : x) + t;
      a1 = low ? -2 * (m + p * c) : 2 * (m - p * c);
      a2 = (low ? y : x) - t;
    }
    b0 /= a0;
    b1 /= a0;
    b2 /= a0;
    a1 /= a0;
    a2 /= a0;
  }
};

struct PeqSpec {
  bool enabled = false;
  double preampLinear = 1;
  size_t bandCount = 0;
  PeqBand bands[MAX_PEQ_BANDS]{};

  bool active(uint32_t rate, size_t channels) const {
    if (!enabled || channels > MAX_PEQ_CHANNELS) return false;
    if (preampLinear != 1) return true;
    for (size_t i = 0; i < bandCount; ++i)
      if (bands[i].effective(rate)) return true;
    return false;
  }
};

static PeqSpec parsePeq(const JVal& req) {
  PeqSpec spec;
  spec.enabled = req.getBool("enabled");
  const double db = req.getNum("preamp");
  if (std::isfinite(db)) spec.preampLinear = std::pow(10.0, std::clamp(db, -24.0, 12.0) / 20);
  const auto* bands = req.get("bands");
  if (!bands || bands->type != JVal::Arr) return spec;
  size_t valid = 0;
  for (const auto& item : bands->arr) {
    const auto type = toLowerAscii(item.getStr("type"));
    PeqBand b;
    if (type == "pk") b.type = 0;
    else if (type == "lsq" || type == "ls" || type == "lsc") b.type = 1;
    else if (type == "hsq" || type == "hs" || type == "hsc") b.type = 2;
    else continue;
    const double freq = item.getNum("freq", NAN), gain = item.getNum("gain", NAN);
    if (!std::isfinite(freq) || !std::isfinite(gain)) continue;
    if (++valid > MAX_PEQ_BANDS) break;
    if (!item.getBool("enabled", true) || freq <= 0) continue;
    b.freq = freq;
    b.gain = std::clamp(gain, -24.0, 24.0);
    const double q = item.getNum("q", NAN);
    b.q = std::isfinite(q) ? std::clamp(q, 0.1, 20.0) : (b.type == 0 ? 1.414 : 0.7071);
    spec.bands[spec.bandCount++] = b;
  }
  return spec;
}

struct PeqChain {
  PeqSpec spec;
  uint64_t version = 0;
  uint32_t sampleRate = 0;
  bool active = false;
  double z1[MAX_PEQ_BANDS][MAX_PEQ_CHANNELS]{};
  double z2[MAX_PEQ_BANDS][MAX_PEQ_CHANNELS]{};

  void reset() {
    std::memset(z1, 0, sizeof(z1));
    std::memset(z2, 0, sizeof(z2));
  }

  double process(double input, size_t ch) {
    double x = std::isfinite(input) ? input * spec.preampLinear : 0;
    for (size_t i = 0; i < spec.bandCount; ++i) {
      const auto& b = spec.bands[i];
      const double y = b.b0 * x + z1[i][ch];
      z1[i][ch] = b.b1 * x - b.a1 * y + z2[i][ch];
      z2[i][ch] = b.b2 * x - b.a2 * y;
      x = y;
    }
    if (!std::isfinite(x)) {
      reset();
      return 0;
    }
    return std::clamp(x, -1.0, 1.0);
  }
};

enum class SampleFormat { Pcm16, Pcm24, Pcm32, Float32, Pcm24In32 };

template<SampleFormat Format>
static double readSample(const uint8_t* src) {
  if constexpr (Format == SampleFormat::Float32) {
    float sample;
    std::memcpy(&sample, src, sizeof(sample));
    return (double)sample;
  } else if constexpr (Format == SampleFormat::Pcm16) {
    int16_t sample;
    std::memcpy(&sample, src, sizeof(sample));
    return (double)sample / 32768.0;
  } else if constexpr (Format == SampleFormat::Pcm24) {
    int32_t sample = (int32_t)((uint32_t)src[0] | ((uint32_t)src[1] << 8) | ((uint32_t)src[2] << 16));
    if (sample & 0x800000) sample |= ~0xFFFFFF;
    return (double)sample / 8388608.0;
  } else {
    int32_t sample;
    std::memcpy(&sample, src, sizeof(sample));
    return (double)sample / 2147483648.0;
  }
}

/* 与 Web Audio 一样使用 256 点 Blackman 窗和 16 段频谱。只读取解码器提供的帧。 */
class RhythmSpectrum {
  static constexpr size_t N = 256;
  double samples_[N]{}, window_[N]{}, cos_[N / 2]{}, sin_[N / 2]{};
  size_t end_ = 0;
  size_t filled_ = 0;

  template<SampleFormat Format>
  void readFrames(const uint8_t* pcm, size_t frames, size_t channels, size_t stride) {
    if (frames > N) {
      pcm += (frames - N) * channels * stride;
      frames = N;
    }
    for (size_t frame = 0; frame < frames; ++frame) {
      double sum = 0;
      for (size_t ch = 0; ch < channels; ++ch, pcm += stride) {
        const double sample = readSample<Format>(pcm);
        if (std::isfinite(sample)) sum += sample;
      }
      samples_[end_] = std::clamp(sum / channels, -1.0, 1.0);
      end_ = (end_ + 1) % N;
    }
    filled_ = std::min(N, filled_ + frames);
  }

public:
  struct Packet { uint16_t bass = 0, level = 0, bands[16]{}; };

  RhythmSpectrum() {
    constexpr double tau = 6.283185307179586;
    for (size_t i = 0; i < N; ++i) {
      const double phase = tau * i / N;
      window_[i] = .42 - .5 * std::cos(phase) + .08 * std::cos(2 * phase);
      if (i < N / 2) { cos_[i] = std::cos(phase); sin_[i] = -std::sin(phase); }
    }
  }

  void reset() { filled_ = end_ = 0; }
  bool ready() const { return filled_ == N; }

  void push(const uint8_t* pcm, uint32_t frames, const SourceFormat& fmt) {
    if (fmt.isFloat && fmt.bitsPerSample == 32) readFrames<SampleFormat::Float32>(pcm, frames, fmt.channels, 4);
    else if (fmt.bitsPerSample == 16) readFrames<SampleFormat::Pcm16>(pcm, frames, fmt.channels, 2);
    else if (fmt.bitsPerSample == 24) readFrames<SampleFormat::Pcm24>(pcm, frames, fmt.channels, 3);
    else if (fmt.bitsPerSample == 32) readFrames<SampleFormat::Pcm32>(pcm, frames, fmt.channels, 4);
  }

  Packet measure() const {
    double re[N], im[N]{};
    double power = 0;
    for (size_t i = 0, reversed = 0; i < N; ++i) {
      const double sample = samples_[(end_ + i) % N];
      re[reversed] = sample * window_[i];
      power += sample * sample;
      // 按位反转索引，把蝶形运算所需的采样提前排好。
      for (size_t bit = N / 2; bit; bit >>= 1) {
        reversed ^= bit;
        if (reversed & bit) break;
      }
    }
    for (size_t width = 2; width <= N; width *= 2) {
      const size_t half = width / 2;
      for (size_t base = 0; base < N; base += width) {
        for (size_t i = 0; i < half; ++i) {
          const size_t phase = i * (N / width);
          const size_t lo = base + i, hi = lo + half;
          const double r = re[hi] * cos_[phase] - im[hi] * sin_[phase];
          const double j = re[hi] * sin_[phase] + im[hi] * cos_[phase];
          re[hi] = re[lo] - r;
          im[hi] = im[lo] - j;
          re[lo] += r;
          im[lo] += j;
        }
      }
    }
    Packet result;
    result.level = static_cast<uint16_t>(std::lround(std::sqrt(power / N) * 1000));
    for (size_t bin = 1; bin < N / 2; ++bin) {
      const double magnitude = std::sqrt(re[bin] * re[bin] + im[bin] * im[bin]) / N;
      const double db = 20 * std::log10(std::max(1e-9, magnitude));
      const auto rounded = static_cast<uint16_t>(std::lround(1000 * std::clamp((db + 90) / 70, 0.0, 1.0)));
      result.bands[bin / 8] = std::max(result.bands[bin / 8], rounded);
      if (bin <= 2) result.bass = std::max(result.bass, rounded);
    }
    return result;
  }
};

template<SampleFormat Format>
static void writeSample(uint8_t* dst, double norm) {
  if (norm > 0.9999999) norm = 0.9999999;
  else if (norm < -1.0) norm = -1.0;

  if constexpr (Format == SampleFormat::Float32) {
    const float sample = (float)norm;
    std::memcpy(dst, &sample, sizeof(sample));
  } else if constexpr (Format == SampleFormat::Pcm16) {
    const int32_t iv = (int32_t)std::llround(norm * 32767.0);
    const int16_t sample = (int16_t)std::clamp(iv, -32768, 32767);
    std::memcpy(dst, &sample, sizeof(sample));
  } else if constexpr (Format == SampleFormat::Pcm24 || Format == SampleFormat::Pcm24In32) {
    const int32_t iv = (int32_t)std::llround(norm * 8388607.0);
    const uint32_t sample = (uint32_t)std::clamp(iv, -8388608, 8388607);
    if constexpr (Format == SampleFormat::Pcm24) {
      dst[0] = (uint8_t)sample;
      dst[1] = (uint8_t)(sample >> 8);
      dst[2] = (uint8_t)(sample >> 16);
    } else {
      const uint32_t packed = sample << 8;
      std::memcpy(dst, &packed, sizeof(packed));
    }
  } else {
    const int64_t iv = std::llround(norm * 2147483647.0);
    const int32_t sample = (int32_t)std::clamp<int64_t>(iv, INT32_MIN, INT32_MAX);
    std::memcpy(dst, &sample, sizeof(sample));
  }
}

template<SampleFormat Src, SampleFormat Dst>
static void convertSampleBlock(const uint8_t* src, uint32_t srcStride, uint8_t* dst, uint32_t dstStride,
                               uint32_t frames, size_t ch, double& curGain, double targetGain, double rampStep,
                               PeqChain* peq) {
  auto convert = [&](size_t samples, double gain) {
    if (peq) {
      for (size_t i = 0; i < samples; i += ch) {
        for (size_t channel = 0; channel < ch; ++channel) {
          const double filtered = peq->process(readSample<Src>(src), channel);
          writeSample<Dst>(dst, filtered * gain);
          src += srcStride;
          dst += dstStride;
        }
      }
      return;
    }
    for (size_t i = 0; i < samples; i++) {
      writeSample<Dst>(dst, readSample<Src>(src) * gain);
      src += srcStride;
      dst += dstStride;
    }
  };

  // 斜坡按帧推进，同一帧各声道共用增益；收敛后按连续样本处理剩余块。
  while (frames > 0 && curGain != targetGain) {
    if (std::abs(targetGain - curGain) <= rampStep) {
      curGain = targetGain;
    } else if (targetGain > curGain) {
      curGain += rampStep;
    } else {
      curGain -= rampStep;
    }
    convert(ch, curGain);
    --frames;
  }
  convert((size_t)frames * ch, curGain);
}

template<SampleFormat Src>
static void convertToHardwareFormat(const uint8_t* src, uint32_t srcStride, uint8_t* dst, const HwFormat& hf,
                                    uint32_t frames, size_t ch, double& curGain, double targetGain, double rampStep,
                                    PeqChain* peq) {
  const uint32_t dstStride = hf.containerBits / 8;
  auto convert = [&]<SampleFormat Dst>() {
    convertSampleBlock<Src, Dst>(src, srcStride, dst, dstStride, frames, ch, curGain, targetGain, rampStep, peq);
  };
  if (hf.isFloat) convert.template operator()<SampleFormat::Float32>();
  else if (hf.containerBits == 16) convert.template operator()<SampleFormat::Pcm16>();
  else if (hf.containerBits == 24) convert.template operator()<SampleFormat::Pcm24>();
  else if (hf.containerBits == 32 && hf.validBits == 24) convert.template operator()<SampleFormat::Pcm24In32>();
  else convert.template operator()<SampleFormat::Pcm32>();
}

static void convertSamples(const uint8_t* src, const SourceFormat& sf,
                           uint8_t* dst, const HwFormat& hf,
                           uint32_t frames, double& curGain, double targetGain, double rampStep, bool bypass,
                           PeqChain* peq) {
  const size_t ch = sf.channels;
  const uint32_t srcStride = sf.bitsPerSample / 8;
  const uint32_t dstStride = hf.containerBits / 8;

  // 满增益直通时保留浮点原始位模式和整数有效位。
  if (!peq && bypass && std::fabs(curGain - 1.0) < 1e-4 && sf.isFloat == hf.isFloat) {
    curGain = 1.0;
    const size_t total = (size_t)frames * ch;
    if (sf.bitsPerSample == 16 && hf.containerBits == 16) {
      std::memcpy(dst, src, total * 2);
      return;
    }
    if (sf.bitsPerSample == 24 && hf.containerBits == 24) {
      std::memcpy(dst, src, total * 3);
      return;
    }
    if (sf.bitsPerSample == 32 && hf.containerBits == 32) {
      std::memcpy(dst, src, total * 4);
      return;
    }
    if ((sf.bitsPerSample == 24 || sf.bitsPerSample == 16) && hf.containerBits == 32) {
      for (size_t i = 0; i < total; i++) {
        const uint8_t* sp = src + i * srcStride;
        uint8_t* dp = dst + i * dstStride;
        if (sf.bitsPerSample == 24) {
          dp[0] = 0;
          dp[1] = sp[0];
          dp[2] = sp[1];
          dp[3] = sp[2];
        } else {
          dp[0] = 0;
          dp[1] = 0;
          dp[2] = sp[0];
          dp[3] = sp[1];
        }
      }
      return;
    }
  }

  if (!peq && curGain <= 1e-9 && targetGain <= 1e-9) {
    curGain = 0.0;
    std::memset(dst, 0, (size_t)frames * ch * dstStride);
    return;
  }

  auto convert = [&]<SampleFormat Src>() {
    convertToHardwareFormat<Src>(src, srcStride, dst, hf, frames, ch, curGain, targetGain, rampStep, peq);
  };
  if (sf.isFloat) convert.template operator()<SampleFormat::Float32>();
  else if (sf.bitsPerSample == 16) convert.template operator()<SampleFormat::Pcm16>();
  else if (sf.bitsPerSample == 24) convert.template operator()<SampleFormat::Pcm24>();
  else convert.template operator()<SampleFormat::Pcm32>();
}

/* ---------------- 热插拔通知监听器 ---------------- */
class AudioEngine;
static AudioEngine* g_engine = nullptr;

class NotificationClient final : public IMMNotificationClient {
  std::atomic<ULONG> ref_{1};
public:
  ULONG STDMETHODCALLTYPE AddRef() override { return ++ref_; }
  ULONG STDMETHODCALLTYPE Release() override {
    ULONG r = --ref_;
    if (r == 0) delete this;
    return r;
  }
  HRESULT STDMETHODCALLTYPE QueryInterface(REFIID riid, void** ppv) override {
    if (riid == __uuidof(IUnknown) || riid == __uuidof(IMMNotificationClient)) {
      *ppv = static_cast<IMMNotificationClient*>(this);
      AddRef();
      return S_OK;
    }
    *ppv = nullptr;
    return E_NOINTERFACE;
  }
  HRESULT STDMETHODCALLTYPE OnDeviceStateChanged(LPCWSTR pwstrDeviceId, DWORD dwNewState) override;
  HRESULT STDMETHODCALLTYPE OnDeviceAdded(LPCWSTR) override;
  HRESULT STDMETHODCALLTYPE OnDeviceRemoved(LPCWSTR pwstrDeviceId) override;
  HRESULT STDMETHODCALLTYPE OnDefaultDeviceChanged(EDataFlow flow, ERole, LPCWSTR) override;
  HRESULT STDMETHODCALLTYPE OnPropertyValueChanged(LPCWSTR, const PROPERTYKEY) override { return S_OK; }
};

/* ---------------- 核心独占音频引擎 ---------------- */
class AudioEngine {
  ComPtr<IMMDeviceEnumerator> enumerator_;
  NotificationClient* notify_ = nullptr;

  std::mutex ctrlMtx_;
  std::mutex peqMtx_;
  PeqSpec peqSpec_;
  std::atomic<uint64_t> peqVersion_{0};
  std::thread renderThread_;
  std::atomic<bool> stopThread_{false};
  std::atomic<bool> playing_{false};
  std::atomic<bool> deviceLostFlag_{false};

  struct QueuedTrack {
    std::string trackId;
    std::string jsonTrackId;
    std::unique_ptr<AudioDecoder> decoder;
    std::vector<uint8_t> warmPcm;
    uint32_t warmFrames = 0;
    uint32_t warmPos = 0;
    bool warmEof = false;
  };

  std::unique_ptr<AudioDecoder> decoder_;
  mutable std::mutex decInfoMtx_;
  SourceFormat curSrcFmt_{};
  bool hasCurSrcFmt_ = false;
  std::vector<uint8_t> curWarmPcm_;
  uint32_t curWarmFrames_ = 0;
  uint32_t curWarmPos_ = 0;
  bool curWarmEof_ = false;
  std::vector<uint8_t> renderPcmBuf_;
  std::vector<uint8_t> readScratchBuf_;
  std::mutex decodeMtx_;
  std::condition_variable decodeCv_;
  std::thread decodeThread_;
  uint32_t decodeRequest_ = 0, decodeFrames_ = 0;
  bool decodeQuit_ = false, decodeOk_ = false, decodeEof_ = false;
  std::unique_ptr<QueuedTrack> retiredTrack_;

  std::atomic<bool> telemetryEnabled_{false};
  std::atomic<uint64_t> telemetryRevision_{0};
  RhythmSpectrum spectrum_;
  uint64_t spectrumRevision_ = 0;
  ULONGLONG lastRhythmMs_ = 0;
  std::mutex telemetryMtx_;
  std::condition_variable telemetryCv_;
  std::thread telemetryThread_;
  RhythmSpectrum::Packet telemetryPacket_;
  uint64_t packetRevision_ = 0;
  bool packetPending_ = false, telemetryQuit_ = false;

  std::mutex nextMtx_;
  std::unique_ptr<QueuedTrack> nextTrack_;
  double nextRgGain_{1.0};

  ComPtr<IMMDevice> device_;
  ComPtr<IAudioClient> client_;
  ComPtr<IAudioRenderClient> renderClient_;
  ComPtr<IAudioClock> clock_;
  HANDLE eventHandle_ = nullptr;

  std::string activeDeviceId_;
  std::string activeDeviceJson_;
  HwFormat hwFmt_{};
  UINT32 bufferFrames_ = 0;
  bool eventDriven_ = true;
  std::atomic<double> volume_{0.78};
  std::atomic<bool> muted_{false};
  std::atomic<double> rgGain_{1.0};
  double curGain_ = 1.0;
  std::atomic<bool> fadeOnPause_{true}, fadingOut_{false}, faded_{false}, fadeInPending_{false};
  double transitionStep_ = 0;

  // 控制线程有限等待，渲染线程只读写原子标志，复用现有逐帧增益转换。
  void fadeBeforeStop() {
    if (!playing_ || !fadeOnPause_ || isBitPerfectNow()) return;
    faded_ = false;
    fadingOut_ = true;
    const auto deadline = GetTickCount64() + 180;
    while (playing_ && !faded_ && GetTickCount64() < deadline) Sleep(1);
  }
  std::atomic<double> posAnchorSec_{0.0};
  std::atomic<uint64_t> decodedFramesWritten_{0};
  std::atomic<LONGLONG> lastWriteQpc_{0};
  LONGLONG qpcFreq_ = 0;
  std::atomic<bool> streamStarted_{false};
  bool preRollDone_ = false;
  UINT64 clockFreq_ = 0;
  std::atomic<bool> endedState_{false};

  std::string propStr(IPropertyStore* store, const PROPERTYKEY& key) {
    if (!store) return {};
    PROPVARIANT pv;
    PropVariantInit(&pv);
    std::string res;
    if (SUCCEEDED(store->GetValue(key, &pv)) && pv.vt == VT_LPWSTR && pv.pwszVal) {
      res = wideToUtf8(pv.pwszVal);
    }
    PropVariantClear(&pv);
    return res;
  }

  void releaseSessionLocked() {
    disableTelemetry();
    stopThread_ = true;
    if (eventHandle_) SetEvent(eventHandle_);
    if (renderThread_.joinable()) {
      ctrlMtx_.unlock();
      renderThread_.join();
      ctrlMtx_.lock();
    }
    if (client_) {
      try { client_->Stop(); } catch (...) {}
    }
    stopDecoder();
    clock_.reset();
    renderClient_.reset();
    client_.reset();
    device_.reset();
    decoder_.reset();
    retiredTrack_.reset();
    {
      std::lock_guard<std::mutex> dlk(decInfoMtx_);
      curSrcFmt_ = SourceFormat{};
      hasCurSrcFmt_ = false;
    }
    curWarmPcm_.clear();
    curWarmFrames_ = 0;
    curWarmPos_ = 0;
    curWarmEof_ = false;
    renderPcmBuf_.clear();
    readScratchBuf_.clear();
    {
      std::lock_guard<std::mutex> nlk(nextMtx_);
      nextTrack_.reset();
    }
    if (eventHandle_) {
      CloseHandle(eventHandle_);
      eventHandle_ = nullptr;
    }
    activeDeviceId_.clear();
    activeDeviceJson_.clear();
    playing_ = false;
    endedState_ = false;
    posAnchorSec_ = 0.0;
    decodedFramesWritten_ = 0;
    lastWriteQpc_ = 0;
    streamStarted_ = false;
    preRollDone_ = false;
    clockFreq_ = 0;
    deviceLostFlag_ = false;
  }

  static bool bypassVolume(bool muted, double volume, double rgGain) {
    return !muted && volume >= 0.999 && std::fabs(rgGain - 1.0) < 1e-4;
  }

  static double readRgGain(const JVal& req, const char* key, double fallback = 1.0) {
    const double gain = req.getNum(key, fallback);
    return std::isfinite(gain) ? std::clamp(gain, 0.05, 4.0) : fallback;
  }

  void publishPeq(const JVal& cfg) {
    const auto spec = parsePeq(cfg);
    std::lock_guard<std::mutex> lock(peqMtx_);
    peqSpec_ = spec;
    peqVersion_.fetch_add(1, std::memory_order_release);
  }

  void refreshPeq(PeqChain& chain) {
    const auto rate = hwFmt_.sampleRate;
    if (chain.version == peqVersion_.load(std::memory_order_acquire) && chain.sampleRate == rate) return;
    {
      std::lock_guard<std::mutex> lock(peqMtx_);
      chain.spec = peqSpec_;
      chain.version = peqVersion_.load(std::memory_order_relaxed);
    }
    chain.sampleRate = rate;
    chain.reset();
    chain.active = chain.spec.active(rate, hwFmt_.channels);
    if (!chain.active) return;
    for (size_t i = 0; i < chain.spec.bandCount; ++i) {
      auto& band = chain.spec.bands[i];
      if (band.effective(rate)) band.compile(rate);
    }
  }

  // 命令线程持有 ctrlMtx_，渲染线程只使用本缓冲区的快照。
  bool peqActiveNow() const {
    return client_ ? peqSpec_.active(hwFmt_.sampleRate, hwFmt_.channels) : peqSpec_.active(0, 0);
  }

  bool isBitPerfectFor(const SourceFormat& sf, bool peqActive) const {
    return !peqActive && !sf.isLossy && hwFmt_.sampleRate == sf.sampleRate && hwFmt_.validBits >= sf.bitsPerSample
        && bypassVolume(muted_.load(), volume_.load(), rgGain_.load());
  }

  bool isBitPerfectNow() const {
    SourceFormat sf{};
    {
      std::lock_guard<std::mutex> dlk(decInfoMtx_);
      if (!hasCurSrcFmt_) return false;
      sf = curSrcFmt_;
    }
    return isBitPerfectFor(sf, peqActiveNow());
  }

  double currentDurationSafe() const {
    std::lock_guard<std::mutex> dlk(decInfoMtx_);
    return hasCurSrcFmt_ ? curSrcFmt_.duration : 0.0;
  }

public:
  // 与 core/loudness.js 同步，保留每声道滤波器和 4 个步长的滚动能量。
  static int scanLoudness(int argc, wchar_t** argv) {
    auto fail = [](const std::string& message) {
      std::printf("{\"ok\":false,\"error\":\"%s\"}\n", jsonEscape(message).c_str());
      return 1;
    };
    if (argc != 3 && argc != 5) return fail("扫描参数错误");
    std::unique_ptr<AudioDecoder> decoder;
    std::string error;
    if (!openDecoderForPath(wideToUtf8(argv[2]), decoder, error)) return fail(error);
    if (argc == 5) {
      auto clip = std::make_unique<ClippedDecoder>(std::move(decoder));
      if (!clip->initialize(std::wcstod(argv[3], nullptr), std::wcstod(argv[4], nullptr))) return fail("分轨范围无效");
      decoder = std::move(clip);
    }
    const auto fmt = decoder->format();
    const auto rate = fmt.sampleRate;
    const auto channels = fmt.channels;
    if (!channels || rate < 8000 || rate > 384000 ||
        (fmt.isFloat ? fmt.bitsPerSample != 32 :
         fmt.bitsPerSample != 16 && fmt.bitsPerSample != 24 && fmt.bitsPerSample != 32)) return fail("PCM 格式无效");
    struct Filter {
      double b0, b1, b2, a1, a2, s1 = 0, s2 = 0;
      double process(double x) {
        const double y = b0*x + s1;
        s1 = b1*x - a1*y + s2;
        s2 = b2*x - a2*y;
        return y;
      }
    };
    auto stage = [rate](double f, double q, bool shelf) {
      const double k = std::tan(3.141592653589793*f/rate), k2 = k*k, d = 1+k/q+k2;
      const double h = std::pow(10., 3.999843853973347/20), m = std::pow(h, 0.4996667741545416);
      return Filter{ shelf ? (h+m*k/q+k2)/d : 1., shelf ? 2*(k2-h)/d : -2.,
                     shelf ? (h-m*k/q+k2)/d : 1., 2*(k2-1)/d, (1-k/q+k2)/d };
    };
    struct Channel {
      Filter pre, high;
      double history[12]{};
      double peak(double x) {
        static constexpr double quarter[] = {
    -0.004943543324663, 0.013803063034349, -0.033324330054876, 0.071811327227205,
    -0.163362581116304, 0.899060898146966, 0.290335879851395, -0.105738568255454,
    0.049236887150793, -0.021901340288485, 0.008316270725821, -0.003293963096746
  };
        static constexpr double half[] = {
    -0.005555892479313, 0.015240669224847, -0.038412939337363, 0.084198597372779,
    -0.184239179733936, 0.628768744952986, 0.628768744952986, -0.184239179733936,
    0.084198597372779, -0.038412939337363, 0.015240669224847, -0.005555892479313
  };
        double a = 0, b = 0, c = 0;
        for (int i = 11; i >= 0; --i) {
          const double v = history[i] = i ? history[i-1] : x;
          a += v*quarter[i]; b += v*half[i]; c += v*quarter[11-i];
        }
        return std::max({std::abs(a), std::abs(b), std::abs(c)});
      }
    };
    std::vector<Channel> states(channels, Channel{
      stage(1681.974450955533, 0.7071752369554196, true),
      stage(38.13547087602444, 0.5003270373238773, false) });
    const auto sample = fmt.isFloat ? &readSample<SampleFormat::Float32> :
        fmt.bitsPerSample == 16 ? &readSample<SampleFormat::Pcm16> :
        fmt.bitsPerSample == 24 ? &readSample<SampleFormat::Pcm24> : &readSample<SampleFormat::Pcm32>;
    const uint32_t hop = static_cast<uint32_t>(std::round(rate*0.1));
    const double gate = std::pow(10., (-70+0.691)/10);
    double parts[4]{}, samplePeak = 0, truePeak = 0;
    uint64_t frames = 0;
    std::vector<double> blocks;
    auto addBlock = [&](double count) {
      const double z = (parts[0]+parts[1]+parts[2]+parts[3])/count;
      if (z > gate) blocks.push_back(z);
    };
    std::vector<uint8_t> pcm;
    bool eof = false;
    while (!eof) {
      uint32_t got = 0;
      if (!decoder->readFrames(8192, pcm, got, eof) || (!got && !eof) ||
          pcm.size() < size_t(got)*channels*(fmt.bitsPerSample/8)) return fail("解码失败");
      auto ptr = pcm.data();
      for (uint32_t i = 0; i < got; ++i) {
        double energy = 0;
        for (unsigned j = 0; j < channels; ++j) {
          const double x = static_cast<float>(sample(ptr));
          if (!std::isfinite(x)) return fail("无效样本");
          ptr += fmt.bitsPerSample/8;
          auto& state = states[j];
          const double y = state.high.process(state.pre.process(x));
          const double w = channels >= 6 && j == 3 ? 0. : j >= (channels == 4 ? 2u : 3u) ? 1.41 : 1.;
          energy += w*y*y;
          samplePeak = std::max(samplePeak, std::abs(x));
          truePeak = std::max(truePeak, state.peak(x));
        }
        auto& part = parts[(frames/hop)%4];
        if (!(frames%hop)) part = 0;
        part += energy;
        if (!(++frames%hop) && frames >= 4*hop) addBlock(4*hop);
      }
    }
    if (!frames) return fail("没有音频帧");
    if (frames < 4*hop) addBlock(static_cast<double>(frames));
    for (auto& state : states) for (int i = 0; i < 11; ++i) truePeak = std::max(truePeak, state.peak(0));
    std::ostringstream out;
    out.precision(17);
    out << "{\"ok\":true,\"sampleRate\":" << rate << ",\"channels\":" << channels
        << ",\"samplePeak\":" << samplePeak << ",\"truePeak\":" << std::max(samplePeak, truePeak)
        << ",\"blockEnergies\":[";
    for (size_t i = 0; i < blocks.size(); ++i) out << (i ? "," : "") << blocks[i];
    out << "]}";
    std::puts(out.str().c_str());
    return 0;
  }

private:
  static bool openDecoderForPath(const std::string& filePath, std::unique_ptr<AudioDecoder>& outDec, std::string& errMsg) {
    outDec.reset();
    std::wstring wpath = utf8ToWide(filePath);
    std::string lowerPath = toLowerAscii(filePath);
    bool isHttpUrl = (lowerPath.rfind("http://", 0) == 0 || lowerPath.rfind("https://", 0) == 0);
    std::string cleanPath = filePath;
    size_t qPos = isHttpUrl ? cleanPath.find_first_of("?#") : std::string::npos;
    if (qPos != std::string::npos) cleanPath = cleanPath.substr(0, qPos);
    std::string ext;
    size_t dot = cleanPath.find_last_of('.');
    if (dot != std::string::npos) ext = toLowerAscii(cleanPath.substr(dot));

    if (!isHttpUrl && ext == ".wav") {
      auto wd = std::make_unique<WavDecoder>();
      if (wd->open(wpath)) {
        outDec = std::move(wd);
        return true;
      }
    }
    auto md = std::make_unique<MfDecoder>();
    if (!md->open(wpath, ext, errMsg)) return false;
    outDec = std::move(md);
    return true;
  }

  static bool openTrackDecoder(const std::string& path, const JVal& req,
                               std::unique_ptr<AudioDecoder>& decoder, std::string& errMsg) {
    if (!openDecoderForPath(path, decoder, errMsg)) return false;
    const double startSec = req.getNum("startSec", 0.0);
    const double endSec = req.getNum("endSec", 0.0);
    if (startSec <= 0.0 && endSec <= 0.0) return true;
    auto clipped = std::make_unique<ClippedDecoder>(std::move(decoder));
    if (!clipped->initialize(startSec, endSec)) {
      errMsg = "无法定位到指定的音频分轨区间";
      return false;
    }
    decoder = std::move(clipped);
    return true;
  }

  bool readCurrentFrames(uint32_t maxFrames, std::vector<uint8_t>& outBytes, uint32_t& outFrames, bool& eof) {
    if (decoder_ && curWarmPos_ >= curWarmFrames_) {
      return decoder_->readFrames(maxFrames, outBytes, outFrames, eof);
    }

    outBytes.clear();
    outFrames = 0;
    eof = false;
    if (!decoder_) { eof = true; return true; }
    const SourceFormat& sf = decoder_->format();
    const size_t srcFrameBytes = (size_t)sf.channels * (sf.bitsPerSample / 8);

    if (curWarmPos_ < curWarmFrames_ && srcFrameBytes > 0) {
      uint32_t take = std::min(maxFrames, curWarmFrames_ - curWarmPos_);
      size_t byteOff = (size_t)curWarmPos_ * srcFrameBytes;
      size_t byteLen = (size_t)take * srcFrameBytes;
      if (byteOff + byteLen <= curWarmPcm_.size()) {
        outBytes.assign(curWarmPcm_.begin() + (ptrdiff_t)byteOff,
                        curWarmPcm_.begin() + (ptrdiff_t)(byteOff + byteLen));
        outFrames = take;
      }
      curWarmPos_ += take;
      if (curWarmPos_ >= curWarmFrames_) {
        curWarmPcm_.clear();
        curWarmFrames_ = 0;
        curWarmPos_ = 0;
        if (curWarmEof_) {
          curWarmEof_ = false;
          eof = true;
          return true;
        }
      }
      if (outFrames >= maxFrames) return true;
    }

    uint32_t rem = maxFrames - outFrames;
    uint32_t moreFrames = 0;
    bool moreEof = false;
    if (!decoder_->readFrames(rem, readScratchBuf_, moreFrames, moreEof)) {
      if (outFrames > 0) return true;
      return false;
    }
    if (moreFrames > 0 && !readScratchBuf_.empty()) {
      outBytes.insert(outBytes.end(), readScratchBuf_.begin(), readScratchBuf_.end());
      outFrames += moreFrames;
    }
    eof = moreEof;
    return true;
  }

  // MF 的系统解码和缓冲扩容都留在解码线程。渲染线程只接收已经解码的 PCM。
  void decodeLoop() {
    const HRESULT com = CoInitializeEx(nullptr, COINIT_MULTITHREADED);
    std::unique_lock<std::mutex> lk(decodeMtx_);
    for (;;) {
      decodeCv_.wait(lk, [&] { return decodeQuit_ || decodeRequest_ != 0; });
      if (decodeQuit_) break;
      const auto frames = decodeRequest_;
      lk.unlock();
      retiredTrack_.reset();
      try { decodeOk_ = readCurrentFrames(frames, renderPcmBuf_, decodeFrames_, decodeEof_); }
      catch (...) { decodeOk_ = false; }
      lk.lock();
      decodeRequest_ = 0;
      decodeCv_.notify_one();
    }
    lk.unlock();
    if (SUCCEEDED(com)) CoUninitialize();
  }

  bool getDecodedFrames(uint32_t frames, uint32_t& written, bool& eof) {
    std::unique_lock<std::mutex> lk(decodeMtx_);
    decodeRequest_ = frames;
    decodeCv_.notify_one();
    decodeCv_.wait(lk, [&] { return decodeRequest_ == 0; });
    written = decodeFrames_;
    eof = decodeEof_;
    return decodeOk_;
  }

  void stopDecoder() {
    if (!decodeThread_.joinable()) return;
    {
      std::lock_guard<std::mutex> lk(decodeMtx_);
      decodeQuit_ = true;
    }
    decodeCv_.notify_one();
    decodeThread_.join();
    decodeQuit_ = false;
  }

  void disableTelemetry() {
    if (telemetryEnabled_.exchange(false)) telemetryRevision_.fetch_add(1);
  }

  void collectRhythm(const uint8_t* pcm, uint32_t frames, const SourceFormat& fmt) {
    if (!telemetryEnabled_.load()) return;
    const auto revision = telemetryRevision_.load();
    if (revision != spectrumRevision_) {
      spectrumRevision_ = revision;
      lastRhythmMs_ = 0;
      spectrum_.reset();
    }
    spectrum_.push(pcm, frames, fmt);
  }

  void publishRhythm() {
    if (!telemetryEnabled_.load() || !spectrum_.ready() || spectrumRevision_ != telemetryRevision_.load()) return;
    const auto now = GetTickCount64();
    if (now - lastRhythmMs_ < 35) return;
    std::unique_lock<std::mutex> lk(telemetryMtx_, std::try_to_lock);
    if (!lk) return;
    lastRhythmMs_ = now;
    telemetryPacket_ = spectrum_.measure();
    packetRevision_ = spectrumRevision_;
    packetPending_ = true;
    telemetryCv_.notify_one();
  }

  void telemetryLoop() {
    std::unique_lock<std::mutex> lk(telemetryMtx_);
    for (;;) {
      telemetryCv_.wait(lk, [&] { return telemetryQuit_ || packetPending_; });
      if (telemetryQuit_) return;
      const auto packet = telemetryPacket_;
      const auto revision = packetRevision_;
      packetPending_ = false;
      lk.unlock();
      char line[192];
      int length = std::snprintf(line, sizeof(line),
          "{\"ev\":\"rhythm\",\"bass\":%u.%03u,\"level\":%u.%03u,\"bands\":[",
          packet.bass / 1000u, packet.bass % 1000u, packet.level / 1000u, packet.level % 1000u);
      for (size_t i = 0; i < 16; ++i) {
        length += std::snprintf(line + length, sizeof(line) - length, "%s%u.%03u",
            i ? "," : "", packet.bands[i] / 1000u, packet.bands[i] % 1000u);
      }
      {
        // 串行化 stdout，并在写入前再次确认旧播放周期的遥测已经失效。
        std::lock_guard<std::mutex> out(g_outMtx);
        if (telemetryEnabled_.load() && playing_.load() && !stopThread_.load() && revision == telemetryRevision_.load()) {
          writeStdout({line, static_cast<size_t>(length)});
          writeStdout("]}\n");
        }
      }
      lk.lock();
    }
  }

  const char* currentVolumeMode() const {
    return bypassVolume(muted_.load(), volume_.load(), rgGain_.load()) ? "bypass" : "software";
  }

  bool initWasapiSession(const std::string& reqDeviceId, const SourceFormat& sf,
                         std::string& errCode, std::string& errMsg) {
    HRESULT hr = S_OK;
    if (reqDeviceId.empty()) {
      hr = enumerator_->GetDefaultAudioEndpoint(eRender, eConsole, device_.put());
    } else {
      std::wstring wid = utf8ToWide(reqDeviceId);
      hr = enumerator_->GetDevice(wid.c_str(), device_.put());
    }
    if (FAILED(hr) || !device_) {
      errCode = "DEVICE_NOT_FOUND";
      errMsg = "找不到指定的音频输出设备";
      return false;
    }

    LPWSTR realIdW = nullptr;
    if (SUCCEEDED(device_->GetId(&realIdW)) && realIdW) {
      activeDeviceId_ = wideToUtf8(realIdW);
      activeDeviceJson_ = jsonEscape(activeDeviceId_);
      CoTaskMemFree(realIdW);
    }

    hr = device_->Activate(__uuidof(IAudioClient), CLSCTX_ALL, nullptr, (void**)client_.put());
    if (FAILED(hr) || !client_) {
      errCode = "AUDIO_CLIENT_FAILED";
      errMsg = "无法激活音频设备端点";
      return false;
    }

    std::vector<HwFormat> candidates;
    if (sf.isFloat) {
      candidates.push_back(makeHwFormat(sf.sampleRate, sf.channels, 32, 32, true));
      candidates.push_back(makeHwFormat(sf.sampleRate, sf.channels, 32, 32, false));
      candidates.push_back(makeHwFormat(sf.sampleRate, sf.channels, 32, 24, false));
      candidates.push_back(makeHwFormat(sf.sampleRate, sf.channels, 16, 16, false));
    } else if (sf.bitsPerSample == 16) {
      candidates.push_back(makeHwFormat(sf.sampleRate, sf.channels, 16, 16, false));
      candidates.push_back(makeHwFormat(sf.sampleRate, sf.channels, 32, 24, false));
      candidates.push_back(makeHwFormat(sf.sampleRate, sf.channels, 32, 32, false));
      candidates.push_back(makeHwFormat(sf.sampleRate, sf.channels, 32, 32, true));
    } else if (sf.bitsPerSample == 24) {
      candidates.push_back(makeHwFormat(sf.sampleRate, sf.channels, 32, 24, false));
      candidates.push_back(makeHwFormat(sf.sampleRate, sf.channels, 24, 24, false));
      candidates.push_back(makeHwFormat(sf.sampleRate, sf.channels, 32, 32, false));
      candidates.push_back(makeHwFormat(sf.sampleRate, sf.channels, 32, 32, true));
      candidates.push_back(makeHwFormat(sf.sampleRate, sf.channels, 16, 16, false));
    } else {
      candidates.push_back(makeHwFormat(sf.sampleRate, sf.channels, 32, 32, false));
      candidates.push_back(makeHwFormat(sf.sampleRate, sf.channels, 32, 24, false));
      candidates.push_back(makeHwFormat(sf.sampleRate, sf.channels, 32, 32, true));
      candidates.push_back(makeHwFormat(sf.sampleRate, sf.channels, 16, 16, false));
    }

    bool matched = false;
    for (const auto& cand : candidates) {
      HRESULT sfHr = client_->IsFormatSupported(AUDCLNT_SHAREMODE_EXCLUSIVE,
                                                reinterpret_cast<const WAVEFORMATEX*>(&cand.wfx), nullptr);
      if (sfHr == S_OK) {
        hwFmt_ = cand;
        matched = true;
        break;
      }
      if (sfHr == AUDCLNT_E_DEVICE_IN_USE) {
        errCode = "DEVICE_IN_USE";
        errMsg = "该输出设备正被其他程序占用，无法启用独占模式";
        return false;
      }
    }
    if (!matched) {
      errCode = "FORMAT_UNSUPPORTED";
      errMsg = "当前输出设备不支持 " + std::to_string(sf.sampleRate) + " Hz 独占输出";
      return false;
    }

    REFERENCE_TIME defPeriod = 100000, minPeriod = 30000;
    client_->GetDevicePeriod(&defPeriod, &minPeriod);
    if (defPeriod <= 0) defPeriod = 100000;

    const WAVEFORMATEX* wfxPtr = reinterpret_cast<const WAVEFORMATEX*>(&hwFmt_.wfx);
    eventDriven_ = true;
    hr = client_->Initialize(AUDCLNT_SHAREMODE_EXCLUSIVE, AUDCLNT_STREAMFLAGS_EVENTCALLBACK,
                             defPeriod, defPeriod, wfxPtr, nullptr);
    if (hr == AUDCLNT_E_BUFFER_SIZE_NOT_ALIGNED) {
      UINT32 frames = 0;
      if (SUCCEEDED(client_->GetBufferSize(&frames)) && frames > 0) {
        REFERENCE_TIME alignedHns = (REFERENCE_TIME)((10000000.0 * (double)frames / (double)hwFmt_.sampleRate) + 0.5);
        client_.reset();
        hr = device_->Activate(__uuidof(IAudioClient), CLSCTX_ALL, nullptr, (void**)client_.put());
        if (SUCCEEDED(hr) && client_) {
          hr = client_->Initialize(AUDCLNT_SHAREMODE_EXCLUSIVE, AUDCLNT_STREAMFLAGS_EVENTCALLBACK,
                                   alignedHns, alignedHns, wfxPtr, nullptr);
        }
      }
    }

    if (hr == AUDCLNT_E_DEVICE_IN_USE) {
      errCode = "DEVICE_IN_USE";
      errMsg = "该输出设备正被其他程序占用，无法启用独占模式";
      return false;
    }

    if (FAILED(hr)) {
      // Event-Driven 不被驱动接受时自动回退至定时独占模式
      eventDriven_ = false;
      client_.reset();
      hr = device_->Activate(__uuidof(IAudioClient), CLSCTX_ALL, nullptr, (void**)client_.put());
      if (SUCCEEDED(hr) && client_) {
        REFERENCE_TIME timerBuf = std::max<REFERENCE_TIME>(defPeriod * 4, 400000LL);
        hr = client_->Initialize(AUDCLNT_SHAREMODE_EXCLUSIVE, 0, timerBuf, 0, wfxPtr, nullptr);
        if (hr == AUDCLNT_E_BUFFER_SIZE_NOT_ALIGNED) {
          UINT32 frames = 0;
          if (SUCCEEDED(client_->GetBufferSize(&frames)) && frames > 0) {
            REFERENCE_TIME alignedHns = (REFERENCE_TIME)((10000000.0 * (double)frames / (double)hwFmt_.sampleRate) + 0.5);
            client_.reset();
            hr = device_->Activate(__uuidof(IAudioClient), CLSCTX_ALL, nullptr, (void**)client_.put());
            if (SUCCEEDED(hr) && client_) {
              hr = client_->Initialize(AUDCLNT_SHAREMODE_EXCLUSIVE, 0, alignedHns, 0, wfxPtr, nullptr);
            }
          }
        }
      }
    }

    if (hr == AUDCLNT_E_DEVICE_IN_USE) {
      errCode = "DEVICE_IN_USE";
      errMsg = "该输出设备正被其他程序占用，无法启用独占模式";
      return false;
    }
    if (FAILED(hr)) {
      errCode = "EXCLUSIVE_INIT_FAILED";
      errMsg = "无法初始化 WASAPI 独占模式";
      return false;
    }

    if (FAILED(client_->GetBufferSize(&bufferFrames_)) || bufferFrames_ == 0) {
      errCode = "EXCLUSIVE_INIT_FAILED";
      errMsg = "获取独占缓冲区大小失败";
      return false;
    }

    if (eventDriven_) {
      eventHandle_ = CreateEventW(nullptr, FALSE, FALSE, nullptr);
      if (!eventHandle_ || FAILED(client_->SetEventHandle(eventHandle_))) {
        errCode = "EXCLUSIVE_INIT_FAILED";
        errMsg = "独占事件句柄注册失败";
        return false;
      }
    }

    if (FAILED(client_->GetService(__uuidof(IAudioRenderClient), (void**)renderClient_.put())) || !renderClient_) {
      errCode = "EXCLUSIVE_INIT_FAILED";
      errMsg = "无法获取音频渲染服务";
      return false;
    }
    if (SUCCEEDED(client_->GetService(__uuidof(IAudioClock), (void**)clock_.put())) && clock_) {
      clock_->GetFrequency(&clockFreq_);
    }

    return true;
  }

  void writeRenderBuffer(uint32_t framesToWrite, bool& decEof, bool& streamErr, uint32_t& silentFramesAfterEof,
                         PeqChain& peq) {
    refreshPeq(peq);
    BYTE* dst = nullptr;
    HRESULT hr = renderClient_->GetBuffer(framesToWrite, &dst);
    if (FAILED(hr) || !dst) {
      if (hr == AUDCLNT_E_DEVICE_INVALIDATED) deviceLostFlag_ = true;
      return;
    }
    const size_t frameBytes = hwFmt_.wfx.Format.nBlockAlign;
    if (decEof || streamErr) {
      std::memset(dst, 0, (size_t)framesToWrite * frameBytes);
      renderClient_->ReleaseBuffer(framesToWrite, AUDCLNT_BUFFERFLAGS_SILENT);
      silentFramesAfterEof += framesToWrite;
      return;
    }

    bool bypass = false;
    double targetGain = 1.0;
    auto updateGain = [&]() {
      const bool muted = muted_.load();
      const double volume = volume_.load();
      const double rg = rgGain_.load();
      bypass = bypassVolume(muted, volume, rg);
      targetGain = muted ? 0.0 : (bypass ? 1.0 : volume * rg);
    };
    updateGain();
    double rampStep = 1.0 / std::max(1.0, (double)hwFmt_.sampleRate * 0.015);

    const bool down = fadingOut_.load();
    const bool up = fadeInPending_.exchange(false) && fadeOnPause_.load() && !down;
    if (bypass && isBitPerfectFor(decoder_->format(), peq.active)) {
      curGain_ = 1.;
      transitionStep_ = 0;
    } else if (down || up || transitionStep_ > 0) {
      if (up) { curGain_ = 0; transitionStep_ = 0; }
      if (down) targetGain = 0;
      bypass = false;
      if (!fadeOnPause_) transitionStep_ = 0;
      else if (transitionStep_ == 0 || (curGain_ == 0 && !down))
        transitionStep_ = std::abs(targetGain - curGain_) / std::max(1., hwFmt_.sampleRate * 0.08);
      rampStep = transitionStep_ > 0 ? transitionStep_ : 4.;
    }

    uint32_t writtenTotal = 0;
    while (writtenTotal < framesToWrite) {
      uint32_t gotFrames = 0;
      bool eof = false;
      if (!getDecodedFrames(framesToWrite - writtenTotal, gotFrames, eof)) {
        streamErr = true;
        break;
      }
      if (gotFrames > 0) {
        const auto& fmt = decoder_->format();
        convertSamples(renderPcmBuf_.data(), fmt,
                       dst + (size_t)writtenTotal * frameBytes,
                       hwFmt_, gotFrames, curGain_, targetGain, rampStep, bypass, peq.active ? &peq : nullptr);
        if (curGain_ == targetGain) {
          if (down) faded_ = true;
          else transitionStep_ = 0;
        }
        collectRhythm(renderPcmBuf_.data(), gotFrames, fmt);
        writtenTotal += gotFrames;
        decodedFramesWritten_.fetch_add(gotFrames, std::memory_order_relaxed);
      }
      if (eof) {
        // Phase 3 无缝播放（Gapless）：同采样率且同声道数的预载下一首在当前同一 DMA 缓冲内无缝拼接，零静音零切频
        std::unique_ptr<QueuedTrack> nxt;
        {
          std::lock_guard<std::mutex> nlk(nextMtx_);
          if (nextTrack_ && nextTrack_->decoder) {
            const auto& nf = nextTrack_->decoder->format();
            if (nf.sampleRate == hwFmt_.sampleRate && nf.channels == hwFmt_.channels) {
              nxt = std::move(nextTrack_);
              rgGain_.store(nextRgGain_);
            } else {
              retiredTrack_ = std::move(nextTrack_);
            }
          }
        }
        if (nxt) {
          peq.reset();
          disableTelemetry();
          // 同一缓冲区余下的帧立即采用下一曲目标增益，保留上一曲的实际增益供平滑过渡。
          updateGain();
          decoder_.swap(nxt->decoder);
          curWarmPcm_.swap(nxt->warmPcm);
          curWarmFrames_ = nxt->warmFrames;
          curWarmPos_ = nxt->warmPos;
          curWarmEof_ = nxt->warmEof;
          const SourceFormat nsf = decoder_->format();
          {
            std::lock_guard<std::mutex> dlk(decInfoMtx_);
            curSrcFmt_ = nsf;
            hasCurSrcFmt_ = true;
          }
          posAnchorSec_ = 0.0;
          decodedFramesWritten_.store(0, std::memory_order_relaxed);
          bool bp = isBitPerfectFor(nsf, peq.active);
          char fields[512];
          std::snprintf(fields, sizeof(fields),
              "\",\"duration\":%.9g,\"pos\":0,\"srcRate\":%u,\"srcBits\":%u,\"srcChannels\":%u,\"srcLossy\":%s,"
              "\"hwRate\":%u,\"hwBits\":%u,\"hwContainerBits\":%u,\"hwChannels\":%u,\"driverMode\":\"%s\","
              "\"volumeMode\":\"%s\",\"rgGain\":%.9g,\"hwVolumeAvailable\":false,\"bitPerfect\":%s,\"peqActive\":%s,\"deviceId\":\"",
              nsf.duration, nsf.sampleRate, unsigned(nsf.bitsPerSample), unsigned(nsf.channels), nsf.isLossy ? "true" : "false",
              hwFmt_.sampleRate, unsigned(hwFmt_.validBits), unsigned(hwFmt_.containerBits), unsigned(hwFmt_.channels),
              eventDriven_ ? "event" : "timer", currentVolumeMode(), rgGain_.load(), bp ? "true" : "false",
              peq.active ? "true" : "false");
          {
            std::lock_guard<std::mutex> out(g_outMtx);
            writeStdout("{\"ev\":\"gapless_advanced\",\"trackId\":\"");
            writeStdout(nxt->jsonTrackId);
            writeStdout(fields);
            writeStdout(activeDeviceJson_);
            writeStdout("\"}\n");
          }
          retiredTrack_ = std::move(nxt);
          continue;
        }
        decEof = true;
        break;
      }
      if (gotFrames == 0) break;
    }

    if (writtenTotal < framesToWrite) {
      std::memset(dst + (size_t)writtenTotal * frameBytes, 0, (size_t)(framesToWrite - writtenTotal) * frameBytes);
    }
    renderClient_->ReleaseBuffer(framesToWrite, (writtenTotal == 0 && streamErr) ? AUDCLNT_BUFFERFLAGS_SILENT : 0);
    if (writtenTotal > 0) {
      LARGE_INTEGER qpc{};
      QueryPerformanceCounter(&qpc);
      lastWriteQpc_.store(qpc.QuadPart, std::memory_order_relaxed);
      publishRhythm();
    }
  }

  void renderLoop() {
    // 加载、跳转、停止均结束旧渲染线程，新线程从全零延迟状态开始。
    PeqChain peq{};
    DWORD taskIndex = 0;
    HANDLE hTask = AvSetMmThreadCharacteristicsW(L"Pro Audio", &taskIndex);

    bool started = false;
    bool decEof = false;
    bool streamErr = false;
    uint32_t silentAfterEof = 0;
    ULONGLONG lastTickMs = 0;

    while (!stopThread_.load()) {
      if (deviceLostFlag_.load()) {
        playing_ = false;
        disableTelemetry();
        emitLine("{\"ev\":\"device_lost\",\"code\":\"DEVICE_INVALIDATED\",\"message\":\"USB 音频设备已断开，已暂停播放\"}");
        break;
      }

      if (!playing_.load()) {
        if (started && client_) {
          client_->Stop();
          started = false;
          streamStarted_ = false;
        }
        Sleep(20);
        continue;
      }

      if (!started) {
        if (!preRollDone_) {
          // 仅首次启动/跳转后写入 1 周期静音，避免 DAC 切换采样率吸合时吞字；普通暂停续播不叠加静音
          BYTE* sil = nullptr;
          UINT32 pad = 0;
          if (eventDriven_) {
            if (SUCCEEDED(renderClient_->GetBuffer(bufferFrames_, &sil)) && sil) {
              std::memset(sil, 0, (size_t)bufferFrames_ * hwFmt_.wfx.Format.nBlockAlign);
              renderClient_->ReleaseBuffer(bufferFrames_, AUDCLNT_BUFFERFLAGS_SILENT);
            }
          } else if (SUCCEEDED(client_->GetCurrentPadding(&pad))) {
            UINT32 avail = bufferFrames_ > pad ? bufferFrames_ - pad : 0;
            if (avail > 0 && SUCCEEDED(renderClient_->GetBuffer(avail, &sil)) && sil) {
              std::memset(sil, 0, (size_t)avail * hwFmt_.wfx.Format.nBlockAlign);
              renderClient_->ReleaseBuffer(avail, AUDCLNT_BUFFERFLAGS_SILENT);
            }
          }
          preRollDone_ = true;
        }
        HRESULT shr = client_->Start();
        if (shr == AUDCLNT_E_DEVICE_INVALIDATED) {
          deviceLostFlag_ = true;
          continue;
        }
        if (FAILED(shr)) {
          playing_ = false;
          disableTelemetry();
          emitLine("{\"ev\":\"error\",\"code\":\"START_FAILED\",\"message\":\"无法启动独占音频流\"}");
          continue;
        }
        started = true;
        streamStarted_ = true;
        LARGE_INTEGER startQpc{};
        QueryPerformanceCounter(&startQpc);
        lastWriteQpc_.store(startQpc.QuadPart, std::memory_order_relaxed);
        decEof = false;
        streamErr = false;
        silentAfterEof = 0;
        lastTickMs = 0;
      }

      if (eventDriven_) {
        DWORD w = WaitForSingleObject(eventHandle_, 300);
        if (stopThread_.load() || !playing_.load()) continue;
        if (w == WAIT_OBJECT_0) {
          writeRenderBuffer(bufferFrames_, decEof, streamErr, silentAfterEof, peq);
        }
      } else {
        Sleep(10);
        if (stopThread_.load() || !playing_.load()) continue;
        UINT32 pad = 0;
        HRESULT phr = client_->GetCurrentPadding(&pad);
        if (phr == AUDCLNT_E_DEVICE_INVALIDATED) {
          deviceLostFlag_ = true;
          continue;
        }
        if (SUCCEEDED(phr) && bufferFrames_ > pad) {
          writeRenderBuffer(bufferFrames_ - pad, decEof, streamErr, silentAfterEof, peq);
        }
      }

      if (deviceLostFlag_.load()) continue;

      if (streamErr) {
        double pos = currentPosLockedUnsafe();
        playing_ = false;
        disableTelemetry();
        if (client_) client_->Stop();
        started = false;
        streamStarted_ = false;
        char buf[256];
        std::snprintf(buf, sizeof(buf),
          "{\"ev\":\"error\",\"code\":\"STREAM_READ_FAILED\",\"pos\":%.4f,\"message\":\"音频流读取中断\"}", pos);
        emitLine(buf);
        continue;
      }

      if (decEof && silentAfterEof >= bufferFrames_) {
        double dur = currentDurationSafe();
        playing_ = false;
        disableTelemetry();
        endedState_ = true;
        if (client_) client_->Stop();
        started = false;
        streamStarted_ = false;
        char buf[192];
        std::snprintf(buf, sizeof(buf), "{\"ev\":\"ended\",\"pos\":%.4f,\"dur\":%.4f}", dur, dur);
        emitLine(buf);
        continue;
      }

      ULONGLONG now = GetTickCount64();
      if (now - lastTickMs >= 80) {
        lastTickMs = now;
        double pos = currentPosLockedUnsafe();
        double dur = currentDurationSafe();
        char buf[192];
        std::snprintf(buf, sizeof(buf), "{\"ev\":\"tick\",\"pos\":%.4f,\"dur\":%.4f}", pos, dur);
        emitLine(buf);
      }
    }

    streamStarted_ = false;
    if (started && client_) client_->Stop();
    if (hTask) AvRevertMmThreadCharacteristics(hTask);
  }

  double currentPosLockedUnsafe() const {
    double pos = posAnchorSec_;
    // 基于已写入的真实解码采样帧数减去硬件缓冲延迟，并叠加 QPC 亚周期插值：
    // 不依赖各厂商 UAC2 驱动（尤其 24-bit 紧致打包格式）下常漂移的 IAudioClock::GetPosition
    uint64_t written = decodedFramesWritten_.load(std::memory_order_relaxed);
    if (written > 0 && hwFmt_.sampleRate > 0) {
      uint64_t latency = 0;
      if (eventDriven_) {
        latency = bufferFrames_;
      } else if (client_) {
        UINT32 pad = 0;
        if (SUCCEEDED(client_->GetCurrentPadding(&pad))) latency = pad;
      }
      uint64_t played = (written > latency) ? (written - latency) : 0;
      double playedSec = (double)played / (double)hwFmt_.sampleRate;
      if (playing_.load() && streamStarted_.load(std::memory_order_relaxed) && !endedState_ && qpcFreq_ > 0) {
        LONGLONG lq = lastWriteQpc_.load(std::memory_order_relaxed);
        if (lq > 0) {
          LARGE_INTEGER nowQpc{};
          QueryPerformanceCounter(&nowQpc);
          double sub = (double)(nowQpc.QuadPart - lq) / (double)qpcFreq_;
          double maxSub = (double)bufferFrames_ / (double)hwFmt_.sampleRate;
          if (sub > 0.0) playedSec += std::min(sub, maxSub);
        }
      }
      pos += playedSec;
    }
    double dur = currentDurationSafe();
    if (dur > 0.0) {
      pos = std::min(pos, dur);
    }
    return std::max(0.0, pos);
  }

public:
  bool init() {
    LARGE_INTEGER fq{};
    QueryPerformanceFrequency(&fq);
    qpcFreq_ = fq.QuadPart;
    HRESULT hr = CoCreateInstance(__uuidof(MMDeviceEnumerator), nullptr, CLSCTX_ALL,
                                  __uuidof(IMMDeviceEnumerator), (void**)enumerator_.put());
    if (FAILED(hr) || !enumerator_) return false;
    notify_ = new NotificationClient();
    enumerator_->RegisterEndpointNotificationCallback(notify_);
    return true;
  }

  ~AudioEngine() {
    {
      std::lock_guard<std::mutex> lk(ctrlMtx_);
      releaseSessionLocked();
    }
    if (telemetryThread_.joinable()) {
      {
        std::lock_guard<std::mutex> lk(telemetryMtx_);
        telemetryQuit_ = true;
      }
      telemetryCv_.notify_one();
      telemetryThread_.join();
    }
    if (enumerator_ && notify_) {
      enumerator_->UnregisterEndpointNotificationCallback(notify_);
      notify_->Release();
      notify_ = nullptr;
    }
  }

  void onHotplugEvent(const std::string& id, bool removedOrInactive) {
    if (removedOrInactive && !id.empty() && id == activeDeviceId_) {
      deviceLostFlag_ = true;
      if (eventHandle_) SetEvent(eventHandle_);
    }
    emitLine("{\"ev\":\"devices_changed\"}");
  }

  std::string cmdDevices(int64_t id) {
    if (!enumerator_) {
      return "{\"id\":" + std::to_string(id) + ",\"ok\":false,\"code\":\"NO_ENUM\",\"message\":\"音频枚举器未初始化\"}";
    }
    std::string defId;
    ComPtr<IMMDevice> defDev;
    if (SUCCEEDED(enumerator_->GetDefaultAudioEndpoint(eRender, eConsole, defDev.put())) && defDev) {
      LPWSTR w = nullptr;
      if (SUCCEEDED(defDev->GetId(&w)) && w) { defId = wideToUtf8(w); CoTaskMemFree(w); }
    }

    ComPtr<IMMDeviceCollection> col;
    if (FAILED(enumerator_->EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE, col.put())) || !col) {
      return "{\"id\":" + std::to_string(id) + ",\"ok\":true,\"devices\":[]}";
    }

    UINT count = 0;
    col->GetCount(&count);
    std::ostringstream oss;
    oss << "{\"id\":" << id << ",\"ok\":true,\"devices\":[";
    bool first = true;
    for (UINT i = 0; i < count; i++) {
      ComPtr<IMMDevice> dev;
      if (FAILED(col->Item(i, dev.put())) || !dev) continue;
      LPWSTR wid = nullptr;
      std::string devId;
      if (SUCCEEDED(dev->GetId(&wid)) && wid) { devId = wideToUtf8(wid); CoTaskMemFree(wid); }
      if (devId.empty()) continue;

      ComPtr<IPropertyStore> store;
      dev->OpenPropertyStore(STGM_READ, store.put());
      std::string name = propStr(store.p, PKEY_Device_FriendlyName);
      if (name.empty()) name = propStr(store.p, PKEY_Device_DeviceDesc);
      if (name.empty()) name = "音频输出设备";
      std::string enumeratorName = propStr(store.p, PKEY_Device_EnumeratorName);
      std::string ifaceName = propStr(store.p, PKEY_DeviceInterface_FriendlyName);

      bool isUsb = containsIgnoreCase(enumeratorName, "USB") ||
                   containsIgnoreCase(ifaceName, "USB") ||
                   containsIgnoreCase(name, "USB") ||
                   containsIgnoreCase(name, "DAC") ||
                   containsIgnoreCase(name, "UAC");

      if (!first) oss << ",";
      first = false;
      oss << "{\"id\":\"" << jsonEscape(devId) << "\","
          << "\"name\":\"" << jsonEscape(name) << "\","
          << "\"isDefault\":" << (devId == defId ? "true" : "false") << ","
          << "\"isUsb\":" << (isUsb ? "true" : "false") << "}";
    }
    oss << "]}";
    return oss.str();
  }

  std::string cmdLoad(int64_t id, const JVal& req) {
    std::lock_guard<std::mutex> lk(ctrlMtx_);
    releaseSessionLocked();
    if (const auto* cfg = req.get("peq"); cfg && cfg->type == JVal::Obj) publishPeq(*cfg);

    std::string filePath = req.getStr("path");
    std::string devId = req.getStr("deviceId");
    fadeInPending_ = false;
    fadeOnPause_ = req.getBool("fadeOnPause", true);
    fadingOut_ = false;
    transitionStep_ = 0;
    volume_ = std::clamp(req.getNum("volume", 0.78), 0.0, 1.0);
    muted_ = req.getBool("muted", false);
    rgGain_ = readRgGain(req, "rgGain");
    curGain_ = muted_.load() ? 0.0
        : (bypassVolume(false, volume_.load(), rgGain_.load()) ? 1.0 : volume_.load() * rgGain_.load());
    bool autoplay = req.getBool("autoplay", true);
    double seekTo = std::max(0.0, req.getNum("seekTo", 0.0));

    if (filePath.empty()) {
      return "{\"id\":" + std::to_string(id) + ",\"ok\":false,\"code\":\"BAD_PATH\",\"message\":\"未提供音频文件路径\"}";
    }

    std::string decErr;
    if (!openTrackDecoder(filePath, req, decoder_, decErr)) {
      return "{\"id\":" + std::to_string(id) + ",\"ok\":false,\"code\":\"E_UNSUPPORTED_FORMAT\",\"message\":\"" + jsonEscape(decErr) + "\"}";
    }

    const SourceFormat sf = decoder_->format();
    {
      std::lock_guard<std::mutex> dlk(decInfoMtx_);
      curSrcFmt_ = sf;
      hasCurSrcFmt_ = true;
    }
    std::string errCode, errMsg;
    if (!initWasapiSession(devId, sf, errCode, errMsg)) {
      releaseSessionLocked();
      return "{\"id\":" + std::to_string(id) + ",\"ok\":false,\"code\":\"" + jsonEscape(errCode) +
             "\",\"message\":\"" + jsonEscape(errMsg) + "\"}";
    }

    decodedFramesWritten_ = 0;
    lastWriteQpc_ = 0;
    streamStarted_ = false;
    preRollDone_ = false;
    posAnchorSec_ = 0.0;
    if (seekTo > 0.0) {
      if (sf.duration > 0.0) seekTo = std::min(seekTo, std::max(0.0, sf.duration - (sf.isClipped ? 0.0 : 0.05)));
      double actualSec = seekTo;
      decoder_->seek(seekTo, actualSec);
      posAnchorSec_ = actualSec;
    }

    // 在启动渲染线程前预留一块 PCM，兼顾下一首无缝切换到更宽的源容器。
    const size_t pcmBytes = (size_t)bufferFrames_ * sf.channels * std::max<size_t>(sizeof(uint32_t), sf.bitsPerSample / 8);
    renderPcmBuf_.reserve(pcmBytes);
    readScratchBuf_.reserve(pcmBytes);

    stopThread_ = false;
    playing_ = autoplay;
    endedState_ = false;
    decodeThread_ = std::thread(&AudioEngine::decodeLoop, this);
    renderThread_ = std::thread(&AudioEngine::renderLoop, this);

    bool bp = isBitPerfectNow();
    std::ostringstream oss;
    oss << "{\"id\":" << id << ",\"ok\":true,"
        << "\"duration\":" << sf.duration << ","
        << "\"pos\":" << posAnchorSec_ << ","
        << "\"srcRate\":" << sf.sampleRate << ","
        << "\"srcBits\":" << sf.bitsPerSample << ","
        << "\"srcChannels\":" << sf.channels << ","
        << "\"srcLossy\":" << (sf.isLossy ? "true" : "false") << ","
        << "\"hwRate\":" << hwFmt_.sampleRate << ","
        << "\"hwBits\":" << hwFmt_.validBits << ","
        << "\"hwContainerBits\":" << hwFmt_.containerBits << ","
        << "\"hwChannels\":" << hwFmt_.channels << ","
        << "\"driverMode\":\"" << (eventDriven_ ? "event" : "timer") << "\","
        << "\"volumeMode\":\"" << currentVolumeMode() << "\","
        << "\"rgGain\":" << rgGain_.load() << ","
        << "\"hwVolumeAvailable\":false,"
        << "\"bitPerfect\":" << (bp ? "true" : "false") << ","
        << "\"peqActive\":" << (peqActiveNow() ? "true" : "false") << ","
        << "\"deviceId\":\"" << jsonEscape(activeDeviceId_) << "\"}";
    return oss.str();
  }

  std::string cmdPlay(int64_t id) {
    std::lock_guard<std::mutex> lk(ctrlMtx_);
    if (!client_) {
      return "{\"id\":" + std::to_string(id) + ",\"ok\":false,\"code\":\"NOT_LOADED\",\"message\":\"未加载音频\"}";
    }
    if (!playing_ && fadeOnPause_ && !isBitPerfectNow()) fadeInPending_ = true;
    if (endedState_) {
      // 播完后重播自动回到开头
      stopThread_ = true;
      if (eventHandle_) SetEvent(eventHandle_);
      if (renderThread_.joinable()) { ctrlMtx_.unlock(); renderThread_.join(); ctrlMtx_.lock(); }
      client_->Reset();
      curWarmPcm_.clear();
      curWarmFrames_ = 0;
      curWarmPos_ = 0;
      curWarmEof_ = false;
      double actualSec = 0.0;
      decoder_->seek(0.0, actualSec);
      posAnchorSec_ = actualSec;
      decodedFramesWritten_ = 0;
      lastWriteQpc_ = 0;
      streamStarted_ = false;
      preRollDone_ = false;
      endedState_ = false;
      stopThread_ = false;
      playing_ = true;
      renderThread_ = std::thread(&AudioEngine::renderLoop, this);
    } else {
      playing_ = true;
    }
    emitLine("{\"ev\":\"state\",\"playing\":true}");
    return "{\"id\":" + std::to_string(id) + ",\"ok\":true}";
  }

  std::string cmdPause(int64_t id) {
    std::lock_guard<std::mutex> lk(ctrlMtx_);
    disableTelemetry();
    if (!client_) return "{\"id\":" + std::to_string(id) + ",\"ok\":true}";
    fadeBeforeStop();
    playing_ = false;
    fadingOut_ = false;
    double cur = currentPosLockedUnsafe();
    emitLine("{\"ev\":\"state\",\"playing\":false}");
    char buf[128];
    std::snprintf(buf, sizeof(buf), "{\"id\":%lld,\"ok\":true,\"pos\":%.4f}", (long long)id, cur);
    return buf;
  }

  std::string cmdStop(int64_t id) {
    std::lock_guard<std::mutex> lk(ctrlMtx_);
    releaseSessionLocked();
    return "{\"id\":" + std::to_string(id) + ",\"ok\":true}";
  }

  std::string cmdSeek(int64_t id, const JVal& req) {
    std::lock_guard<std::mutex> lk(ctrlMtx_);
    if (!client_) {
      return "{\"id\":" + std::to_string(id) + ",\"ok\":false,\"code\":\"NOT_LOADED\",\"message\":\"未加载音频\"}";
    }
    double target = std::max(0.0, req.getNum("time", 0.0));

    bool wasPlaying = playing_.load();
    fadeBeforeStop();
    stopThread_ = true;
    telemetryRevision_.fetch_add(1);
    if (eventHandle_) SetEvent(eventHandle_);
    if (renderThread_.joinable()) {
      ctrlMtx_.unlock();
      renderThread_.join();
      ctrlMtx_.lock();
    }

    const auto& fmt = decoder_->format();
    if (fmt.duration > 0.0) target = std::min(target, std::max(0.0, fmt.duration - (fmt.isClipped ? 0.0 : 0.05)));
    client_->Stop();
    client_->Reset();
    curWarmPcm_.clear();
    curWarmFrames_ = 0;
    curWarmPos_ = 0;
    curWarmEof_ = false;
    double actualSec = target;
    decoder_->seek(target, actualSec);
    posAnchorSec_ = actualSec;
    decodedFramesWritten_ = 0;
    lastWriteQpc_ = 0;
    streamStarted_ = false;
    preRollDone_ = false;
    endedState_ = false;
    stopThread_ = false;
    fadingOut_ = false;
    fadeInPending_ = wasPlaying && fadeOnPause_ && !isBitPerfectNow();
    playing_ = wasPlaying;
    renderThread_ = std::thread(&AudioEngine::renderLoop, this);

    char buf[128];
    std::snprintf(buf, sizeof(buf), "{\"id\":%lld,\"ok\":true,\"pos\":%.4f}", (long long)id, actualSec);
    return buf;
  }

  std::string cmdSetPeq(int64_t id, const JVal& req) {
    std::lock_guard<std::mutex> lk(ctrlMtx_);
    publishPeq(req);
    std::ostringstream oss;
    oss << "{\"id\":" << id << ",\"ok\":true,"
        << "\"peqActive\":" << (peqActiveNow() ? "true" : "false") << ","
        << "\"bitPerfect\":" << (isBitPerfectNow() ? "true" : "false") << "}";
    return oss.str();
  }

  std::string cmdVolume(int64_t id, const JVal& req) {
    std::lock_guard<std::mutex> lk(ctrlMtx_);
    const auto nextId = req.getStr("nextTrackId");
    {
      std::lock_guard<std::mutex> nlk(nextMtx_);
      fadeOnPause_ = req.getBool("fadeOnPause", fadeOnPause_.load());
      volume_ = std::clamp(req.getNum("volume", volume_.load()), 0.0, 1.0);
      muted_ = req.getBool("muted", muted_.load());
      rgGain_ = readRgGain(req, "rgGain", rgGain_.load());
      if (!nextId.empty() && nextTrack_ && nextTrack_->trackId == nextId) {
        nextRgGain_ = readRgGain(req, "nextRgGain", nextRgGain_);
      }
    }
    bool bp = isBitPerfectNow();
    std::ostringstream oss;
    oss << "{\"id\":" << id << ",\"ok\":true,"
        << "\"bitPerfect\":" << (bp ? "true" : "false") << ","
        << "\"peqActive\":" << (peqActiveNow() ? "true" : "false") << ","
        << "\"volumeMode\":\"" << currentVolumeMode() << "\","
        << "\"rgGain\":" << rgGain_.load() << ","
        << "\"hwVolumeAvailable\":false}";
    return oss.str();
  }

  std::string cmdQueueNext(int64_t id, const JVal& req) {
    std::string filePath = req.getStr("path");
    std::string trackId = req.getStr("trackId");
    if (filePath.empty()) {
      return "{\"id\":" + std::to_string(id) + ",\"ok\":false,\"code\":\"BAD_PATH\",\"message\":\"未提供下一首音频路径\"}";
    }
    uint32_t curRate = 0;
    uint16_t curCh = 0;
    {
      std::lock_guard<std::mutex> lk(ctrlMtx_);
      if (!client_) {
        return "{\"id\":" + std::to_string(id) + ",\"ok\":false,\"code\":\"NOT_LOADED\",\"message\":\"当前无活动独占会话\"}";
      }
      curRate = hwFmt_.sampleRate;
      curCh = hwFmt_.channels;
    }

    // 在锁外完成下一首解码器打开与首段 PCM 预热（4096 帧），绝不阻塞实时音频渲染线程
    std::unique_ptr<AudioDecoder> nd;
    std::string decErr;
    if (!openTrackDecoder(filePath, req, nd, decErr)) {
      return "{\"id\":" + std::to_string(id) + ",\"ok\":false,\"code\":\"E_UNSUPPORTED_FORMAT\",\"message\":\"" + jsonEscape(decErr) + "\"}";
    }
    const SourceFormat nsf = nd->format();
    if (nsf.sampleRate != curRate || nsf.channels != curCh) {
      {
        std::lock_guard<std::mutex> nlk(nextMtx_);
        nextTrack_.reset();
      }
      std::ostringstream oss;
      oss << "{\"id\":" << id << ",\"ok\":true,\"compatible\":false,\"reason\":\"FORMAT_CHANGE\","
          << "\"nextRate\":" << nsf.sampleRate << ",\"hwRate\":" << curRate << ","
          << "\"nextChannels\":" << nsf.channels << ",\"hwChannels\":" << curCh << "}";
      return oss.str();
    }

    auto qt = std::make_unique<QueuedTrack>();
    qt->trackId = trackId;
    qt->jsonTrackId = jsonEscape(trackId);
    uint32_t warmGot = 0;
    bool warmEof = false;
    if (nd->readFrames(4096, qt->warmPcm, warmGot, warmEof)) {
      qt->warmFrames = warmGot;
      qt->warmPos = 0;
      qt->warmEof = warmEof;
    }
    qt->decoder = std::move(nd);

    {
      std::lock_guard<std::mutex> nlk(nextMtx_);
      nextRgGain_ = readRgGain(req, "rgGain");
      nextTrack_ = std::move(qt);
    }
    std::ostringstream oss;
    oss << "{\"id\":" << id << ",\"ok\":true,\"compatible\":true,"
        << "\"nextRate\":" << nsf.sampleRate << ",\"hwRate\":" << curRate << ","
        << "\"duration\":" << nsf.duration << "}";
    return oss.str();
  }

  std::string cmdClearNext(int64_t id) {
    std::lock_guard<std::mutex> nlk(nextMtx_);
    nextTrack_.reset();
    return "{\"id\":" + std::to_string(id) + ",\"ok\":true}";
  }

  std::string cmdTelemetry(int64_t id, const JVal& req) {
    if (req.getBool("enabled", false) && playing_.load()) {
      if (!telemetryThread_.joinable()) telemetryThread_ = std::thread(&AudioEngine::telemetryLoop, this);
      telemetryEnabled_ = true;
    } else {
      disableTelemetry();
    }
    return "{\"id\":" + std::to_string(id) + ",\"ok\":true}";
  }
};

HRESULT STDMETHODCALLTYPE NotificationClient::OnDeviceStateChanged(LPCWSTR pwstrDeviceId, DWORD dwNewState) {
  if (g_engine && pwstrDeviceId) {
    g_engine->onHotplugEvent(wideToUtf8(pwstrDeviceId), dwNewState != DEVICE_STATE_ACTIVE);
  }
  return S_OK;
}
HRESULT STDMETHODCALLTYPE NotificationClient::OnDeviceAdded(LPCWSTR pwstrDeviceId) {
  if (g_engine) g_engine->onHotplugEvent(pwstrDeviceId ? wideToUtf8(pwstrDeviceId) : "", false);
  return S_OK;
}
HRESULT STDMETHODCALLTYPE NotificationClient::OnDeviceRemoved(LPCWSTR pwstrDeviceId) {
  if (g_engine && pwstrDeviceId) g_engine->onHotplugEvent(wideToUtf8(pwstrDeviceId), true);
  return S_OK;
}
HRESULT STDMETHODCALLTYPE NotificationClient::OnDefaultDeviceChanged(EDataFlow flow, ERole role, LPCWSTR) {
  if (g_engine && flow == eRender && role == eConsole) g_engine->onHotplugEvent("", false);
  return S_OK;
}

int main() {
  _setmode(_fileno(stdin), _O_BINARY);
  _setmode(_fileno(stdout), _O_BINARY);
  setvbuf(stdout, NULL, _IONBF, 0);

  HRESULT comHr = CoInitializeEx(nullptr, COINIT_MULTITHREADED);
  MFStartup(MF_VERSION);
  int argc = 0;
  auto argv = CommandLineToArgvW(GetCommandLineW(), &argc);
  if (argv && argc >= 2 && std::wcscmp(argv[1], L"--scan-loudness") == 0) {
    int result = 1;
    try { result = AudioEngine::scanLoudness(argc, argv); }
    catch (...) { std::puts("{\"ok\":false,\"error\":\"扫描失败\"}"); }
    LocalFree(argv);
    MFShutdown();
    if (SUCCEEDED(comHr)) CoUninitialize();
    return result;
  }
  if (argv) LocalFree(argv);

  {
    AudioEngine engine;
    g_engine = &engine;
    if (!engine.init()) {
      emitLine("{\"ev\":\"error\",\"code\":\"INIT_FAILED\",\"message\":\"初始化音频接口失败\"}");
    }
    emitLine("{\"ev\":\"ready\"}");

    std::string line;
    char buf[4096];
    auto processLine = [&](const std::string& raw) {
      if (raw.empty()) return true;
      JParser parser(raw);
      JVal req;
      if (!parser.parseValue(req) || req.type != JVal::Obj) return true;
      int64_t id = req.getInt("id", 0);
      std::string cmd = req.getStr("cmd");
      if (cmd == "ping") {
        emitLine("{\"id\":" + std::to_string(id) + ",\"ok\":true,\"version\":\"2.6.1\"}");
      } else if (cmd == "devices") {
        emitLine(engine.cmdDevices(id));
      } else if (cmd == "load") {
        emitLine(engine.cmdLoad(id, req));
      } else if (cmd == "play") {
        emitLine(engine.cmdPlay(id));
      } else if (cmd == "pause") {
        emitLine(engine.cmdPause(id));
      } else if (cmd == "stop") {
        emitLine(engine.cmdStop(id));
      } else if (cmd == "seek") {
        emitLine(engine.cmdSeek(id, req));
      } else if (cmd == "volume") {
        emitLine(engine.cmdVolume(id, req));
      } else if (cmd == "set_peq") {
        emitLine(engine.cmdSetPeq(id, req));
      } else if (cmd == "queue_next") {
        emitLine(engine.cmdQueueNext(id, req));
      } else if (cmd == "clear_next") {
        emitLine(engine.cmdClearNext(id));
      } else if (cmd == "telemetry") {
        emitLine(engine.cmdTelemetry(id, req));
      } else if (cmd == "quit") {
        emitLine("{\"id\":" + std::to_string(id) + ",\"ok\":true}");
        return false;
      } else {
        emitLine("{\"id\":" + std::to_string(id) + ",\"ok\":false,\"code\":\"BAD_CMD\",\"message\":\"未知指令\"}");
      }
      return true;
    };

    const int stdinFd = _fileno(stdin);
    while (true) {
      int nr = _read(stdinFd, buf, sizeof(buf));
      if (nr <= 0) break;
      size_t n = (size_t)nr;
      for (size_t i = 0; i < n; i++) {
        if (buf[i] == '\n') {
          if (!line.empty() && line.back() == '\r') line.pop_back();
          bool keep = processLine(line);
          line.clear();
          if (!keep) goto loop_done;
        } else {
          line.push_back(buf[i]);
        }
      }
    }
    if (!line.empty()) {
      if (line.back() == '\r') line.pop_back();
      processLine(line);
    }

  loop_done:
    g_engine = nullptr;
  }

  MFShutdown();
  if (SUCCEEDED(comHr)) CoUninitialize();
  return 0;
}
