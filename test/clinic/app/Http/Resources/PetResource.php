<?php
namespace App\Http\Resources;

use Illuminate\Http\Resources\Json\JsonResource;

class PetResource extends JsonResource
{
    public function toArray($request): array
    {
        return [
            'name' => $this->name,
            'born_on' => $this->born_on,
            'visits' => VisitResource::collection($this->whenLoaded('visits')),
            'allergies' => $this->allergies->map(fn ($medicine) => ['name' => $medicine->name, 'severity' => $medicine->pivot->severity]),
        ];
    }
}
