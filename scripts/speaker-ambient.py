"""Local ONNX speaker turns, with anonymous labels scoped to this worker/session.

No enrollment, names, remote API, or persisted voiceprints. Overlapping speech
is flagged; this is diarization, not audio source separation.
"""
from pathlib import Path
import uuid
import numpy as np


def speech_turns(raw, voice_spans, duration, rate=16000):
    """Intersect turns with VAD, flag overlap, preserve uncovered speech as unknown."""
    output = []
    for voice in voice_spans:
        left, right = voice['start'] / rate, min(duration, voice['end'] / rate)
        turns = [(max(left, float(t.start)), min(right, float(t.end)), t.speaker)
                 for t in raw if t.end > left and t.start < right]
        boundaries = sorted({left, right, *(x for a, b, _ in turns for x in (a, b))})
        for a, b in zip(boundaries, boundaries[1:]):
            if b - a < 0.001:
                continue
            speakers = {s for start, end, s in turns if start < b and end > a}
            speaker = next(iter(speakers)) if len(speakers) == 1 else None
            uncertain = len(speakers) != 1
            if (output and output[-1]['speaker'] == speaker
                    and output[-1]['uncertain'] == uncertain and a-output[-1]['end'] <= 0.25
                    and b-output[-1]['start'] <= 30):
                output[-1]['end'] = b
            else:
                output.append(dict(start=a, end=b, speaker=speaker, uncertain=uncertain))
    # Tiny VAD/segmentation boundary disagreements do not warrant a new ASR
    # invocation on 30 ms of audio. Attach only to an unambiguous neighbour.
    for index, turn in enumerate(output):
        if turn['speaker'] is None and turn['end']-turn['start'] <= 1.0:
            neighbours = {output[i]['speaker'] for i in (index-1, index+1)
                          if 0 <= i < len(output) and output[i]['speaker'] is not None
                          and (turn['start']-output[i]['end'] if i<index else output[i]['start']-turn['end'])<=0.25}
            if len(neighbours) == 1:
                turn['speaker'] = next(iter(neighbours))
    merged=[]
    for turn in output:
        if (merged and merged[-1]['speaker']==turn['speaker']
                and turn['start']-merged[-1]['end']<=0.25
                and turn['end']-merged[-1]['start']<=30):
            merged[-1]['end']=turn['end']
            merged[-1]['uncertain'] |= turn['uncertain']
        else:
            merged.append(dict(turn))
    return merged


class LocalDiarizer:
    def __init__(self, settings):
        import sherpa_onnx as so
        for key in ('segmentationModel', 'embeddingModel'):
            if not Path(settings[key]).is_file():
                raise ValueError('Missing local speaker model: ' + key)
        embedding = so.SpeakerEmbeddingExtractorConfig(
            model=settings['embeddingModel'], num_threads=2, provider='cpu')
        config = so.OfflineSpeakerDiarizationConfig(
            segmentation=so.OfflineSpeakerSegmentationModelConfig(
                pyannote=so.OfflineSpeakerSegmentationPyannoteModelConfig(
                    model=settings['segmentationModel']),
                num_threads=2, provider='cpu'),
            embedding=embedding,
            clustering=so.FastClusteringConfig(num_clusters=-1,
                threshold=float(settings.get('clusterThreshold', 0.5))),
            min_duration_on=0.3, min_duration_off=0.5)
        if not config.validate():
            raise ValueError('Invalid offline speaker configuration')
        self.model = so.OfflineSpeakerDiarization(config)
        self.extractor = so.SpeakerEmbeddingExtractor(embedding)
        self.threshold = float(settings.get('matchThreshold', 0.6))
        self.scope = uuid.uuid4().hex[:8]
        self.banks = {}

    def turns(self, samples, spans, session='clip'):
        raw = self.model.process(samples).sort_by_start_time()
        turns = speech_turns(raw, spans, len(samples)/16000)
        # Keep at most 16 anonymous centroids, only in RAM. New capture/session
        # and worker restart have a new scope; labels never imply real identity.
        if session not in self.banks:
            if len(self.banks) >= 4:
                self.banks.pop(next(iter(self.banks)))
            self.banks[session] = {'vectors': [], 'scope': uuid.uuid4().hex[:8]}
        bank = self.banks[session]['vectors']
        mapping = {}
        for speaker in sorted({t['speaker'] for t in turns if t['speaker'] is not None}):
            pieces = [samples[int(t['start']*16000):int(t['end']*16000)]
                      for t in turns if t['speaker'] == speaker and t['end']-t['start'] >= 0.6]
            if not pieces:
                mapping[speaker] = 'unknown'
                continue
            stream = self.extractor.create_stream()
            stream.accept_waveform(16000, np.concatenate(pieces)[:16000*20])
            stream.input_finished()
            if not self.extractor.is_ready(stream):
                mapping[speaker] = 'unknown'
                continue
            vector = np.asarray(self.extractor.compute(stream), dtype=np.float32)
            vector /= max(float(np.linalg.norm(vector)), 1e-9)
            scores = [float(vector @ item) for item in bank]
            best = int(np.argmax(scores)) if scores else -1
            used = set(mapping.values())
            if best >= 0 and scores[best] >= self.threshold and f'speaker_{best+1}' not in used:
                # Do not adapt a known centroid: noisy minutes cannot poison it.
                mapping[speaker] = f'speaker_{best+1}'
            elif len(bank) < 16:
                bank.append(vector)
                mapping[speaker] = f'speaker_{len(bank)}'
            else:
                mapping[speaker] = 'unknown'
        for turn in turns:
            turn['speaker'] = mapping.get(turn['speaker'], 'unknown')
            turn['uncertain'] |= turn['speaker'] == 'unknown'
        return turns, session + ':' + self.scope + ':' + self.banks[session]['scope']
